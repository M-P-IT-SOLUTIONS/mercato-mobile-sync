import { createHash } from 'node:crypto'
import { z, ZodError } from 'zod'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { CommandBus, CommandRuntimeContext } from '@open-mercato/shared/lib/commands'
import { isCrudHttpError } from '@open-mercato/shared/lib/crud/errors'
import { getMobileSyncAdapter } from './registry'
import type { AdapterContext, SyncScope, WireRecord } from './types'
import { AdapterRejection, toIsoVersion } from './types'
import { recordTombstone } from './tombstones'

export const pushOperationSchema = z.object({
  opId: z.string().uuid(),
  opType: z.enum(['create', 'update', 'delete']),
  entityType: z.string().min(1),
  entityId: z.string().uuid(),
  baseVersion: z.string().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
  clientTimestamp: z.string().optional(),
})

export const pushRequestSchema = z.object({
  operations: z.array(pushOperationSchema).max(100),
})

export type PushOperation = z.infer<typeof pushOperationSchema>

export type PushResult = {
  opId: string
  status: 'applied' | 'conflict' | 'rejected'
  replayed?: boolean
  entityId: string
  newVersion?: string
  record?: WireRecord
  serverVersion?: string | null
  serverRecord?: WireRecord | null
  error?: { code: string; message: string; details?: Record<string, unknown> }
}

type Services = {
  em: EntityManager
  commandBus: CommandBus
  commandCtx: CommandRuntimeContext
  scope: SyncScope
  /** True when the caller has all the given OM features in the current tenant/organization. */
  authorize: (features: string[]) => Promise<boolean>
}

function requestHash(op: PushOperation): string {
  const { opType, entityType, entityId, baseVersion, payload } = op
  return createHash('sha256')
    .update(JSON.stringify({ opType, entityType, entityId, baseVersion: baseVersion ?? null, payload }))
    .digest('hex')
}

function rejected(op: PushOperation, code: string, message: string, details?: Record<string, unknown>): PushResult {
  return { opId: op.opId, status: 'rejected', entityId: op.entityId, error: { code, message, ...(details ? { details } : {}) } }
}

function conflict(
  op: PushOperation,
  serverRecord: WireRecord | null,
  clientId: string,
  error?: { code: string; message: string },
): PushResult {
  return {
    opId: op.opId,
    status: 'conflict',
    entityId: op.entityId,
    error: error ?? { code: 'VERSION_CONFLICT', message: serverRecord ? 'Version mismatch' : 'Record does not exist' },
    serverVersion: serverRecord?.version ?? null,
    serverRecord: serverRecord ? { ...serverRecord, id: clientId } : null,
  }
}

async function lock(em: EntityManager, key: string) {
  await em.execute('select pg_advisory_xact_lock(hashtextextended(?::text, 0))', [key])
}

/** 409 codes that mean "the server state moved on" (contract §4): the user decides with the fresh record. */
const STATE_CONFLICT_CODES = new Set([
  'invalid_putaway_state',
  'invalid_receipt_state',
  'putaway_complete_quantity_conflict',
  // wms_ops universal tasks (docs/wms-tasks-contract.md §9)
  'invalid_task_state',
  'task_not_assigned_to_you',
])

/**
 * Errors thrown by OM commands / adapters, translated to contract results (contract §4).
 * Unknown errors propagate (HTTP 500).
 */
async function mapCommandError(
  op: PushOperation,
  error: unknown,
  clientId: string,
  loadCurrent: () => Promise<WireRecord | null>,
): Promise<PushResult | null> {
  if (error instanceof AdapterRejection) return rejected(op, error.code, error.message, error.details)
  if (error instanceof ZodError) {
    const issue = error.issues[0]
    return rejected(op, 'VALIDATION_ERROR', issue?.message ?? 'Invalid input', {
      field: issue?.path?.[0] ?? null,
      issues: error.issues,
    })
  }
  if (isCrudHttpError(error)) {
    const omCode = typeof error.body?.error === 'string' ? error.body.error : null
    if (error.status === 400 || error.status === 422) {
      return rejected(op, 'VALIDATION_ERROR', String(error.body?.error ?? 'Invalid input'), { body: error.body })
    }
    if (error.status === 403) return rejected(op, 'FORBIDDEN', String(error.body?.error ?? 'Forbidden'))
    if (error.status === 404) return conflict(op, null, clientId)
    if (error.status === 409) {
      if (omCode && STATE_CONFLICT_CODES.has(omCode)) {
        return conflict(op, await loadCurrent(), clientId, { code: 'STATE_CONFLICT', message: omCode })
      }
      return rejected(op, 'BUSINESS_RULE', omCode ?? 'Conflict', { body: error.body })
    }
  }
  return null
}

/**
 * Processes one operation. Order inside the transaction:
 *   1. advisory lock on the opId, then on the record (serializes concurrent writes);
 *   2. idempotency check (BEFORE the version check, contract §1);
 *   3. client id -> server id;
 *   4. version check against the current server state;
 *   5. OM command through the adapter;
 *   6. result stored in mobile_sync_operations.
 * PoC limitation: OM comment commands open their own EntityManager, so the
 * business write and the stored result are not one transaction (contract §6, risk 2).
 */
export async function processOperation(services: Services, op: PushOperation): Promise<PushResult> {
  const adapter = getMobileSyncAdapter(op.entityType)
  if (!adapter) return rejected(op, 'UNKNOWN_ENTITY_TYPE', `Unknown entityType ${op.entityType}`)
  if (adapter.readOnly) return rejected(op, 'READ_ONLY_ENTITY', `${op.entityType} is read-only`)
  if (adapter.supportedOps && !adapter.supportedOps.includes(op.opType)) {
    return rejected(op, 'UNSUPPORTED_OP', `${op.opType} is not supported for ${op.entityType}`)
  }
  if (!(await services.authorize(adapter.features.write))) {
    return rejected(op, 'FORBIDDEN', `Missing permission to write ${op.entityType}`)
  }

  const { scope } = services
  const hash = requestHash(op)

  return services.em.fork().transactional(async (em) => {
    await lock(em, `mobile_sync:op:${scope.tenantId}:${scope.userId}:${op.opId}`)
    await lock(em, `mobile_sync:rec:${scope.tenantId}:${op.entityType}:${op.entityId}`)

    const previous = (await em.execute(
      'select request_hash, result from mobile_sync_operations where tenant_id = ? and user_id = ? and op_id = ?',
      [scope.tenantId, scope.userId, op.opId],
    )) as Array<{ request_hash: string; result: PushResult }>
    if (previous[0]) {
      if (previous[0].request_hash !== hash) {
        return rejected(op, 'IDEMPOTENCY_KEY_MISMATCH', 'opId was already used with a different request')
      }
      return { ...previous[0].result, replayed: true }
    }

    const ctx: AdapterContext = {
      em,
      commandBus: services.commandBus,
      commandCtx: services.commandCtx,
      scope,
      authorize: services.authorize,
      opId: op.opId,
      clientTimestamp: op.clientTimestamp,
      entityId: op.entityId,
    }
    const mapped = (await em.execute(
      'select server_id from mobile_sync_id_map where tenant_id = ? and entity_type = ? and client_id = ?',
      [scope.tenantId, op.entityType, op.entityId],
    )) as Array<{ server_id: string }>
    // No mapping: the record came from the server (pull), so its id is the server id.
    const serverId = mapped[0]?.server_id ?? op.entityId
    const current = await adapter.load(ctx, serverId)
    const base = toIsoVersion(op.baseVersion)
    const checkVersion = adapter.requiresVersionCheck ? adapter.requiresVersionCheck(op.opType, op.payload) : true

    let result: PushResult
    try {
      if (op.opType === 'create') {
        if (current) {
          result = conflict(op, current, op.entityId)
        } else {
          const newServerId = await adapter.create(ctx, op.payload)
          if (newServerId !== op.entityId) {
            await em.execute(
              `insert into mobile_sync_id_map (tenant_id, organization_id, entity_type, client_id, server_id)
               values (?, ?, ?, ?, ?) on conflict (tenant_id, entity_type, client_id) do update set server_id = excluded.server_id`,
              [scope.tenantId, scope.organizationId, op.entityType, op.entityId, newServerId],
            )
          }
          const record = await adapter.load(ctx, newServerId)
          result = applied(op, record)
        }
      } else if (op.opType === 'update') {
        if (!current || (checkVersion && current.version !== base)) {
          result = conflict(op, current, op.entityId)
        } else {
          await adapter.update(ctx, serverId, op.payload)
          result = applied(op, await adapter.load(ctx, serverId))
        }
      } else {
        if (!current) {
          result = { opId: op.opId, status: 'applied', entityId: op.entityId }
        } else if (checkVersion && current.version !== base) {
          result = conflict(op, current, op.entityId)
        } else {
          await adapter.delete(ctx, serverId)
          // The deleted-event subscriber records it too; this keeps pull correct even if the event is lost.
          await recordTombstone(em, { ...scope, entityType: op.entityType, serverId })
          result = { opId: op.opId, status: 'applied', entityId: op.entityId }
        }
      }
    } catch (error) {
      const mappedError = await mapCommandError(op, error, op.entityId, () => adapter.load(ctx, serverId))
      if (!mappedError) throw error
      result = mappedError
    }

    await em.execute(
      `insert into mobile_sync_operations (tenant_id, user_id, op_id, request_hash, result) values (?, ?, ?, ?, ?::jsonb)`,
      [scope.tenantId, scope.userId, op.opId, hash, JSON.stringify(result)],
    )
    return { ...result, replayed: false }
  })
}

function applied(op: PushOperation, record: WireRecord | null): PushResult {
  const wire = record ? { ...record, id: op.entityId } : undefined
  return {
    opId: op.opId,
    status: 'applied',
    entityId: op.entityId,
    ...(wire ? { newVersion: wire.version, record: wire } : {}),
  }
}
