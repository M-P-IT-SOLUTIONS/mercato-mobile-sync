import type {
  AdapterContext,
  MobileSyncAdapter,
  PullChange,
  PullContext,
  PullPosition,
  SyncOpType,
  WireRecord,
} from '../../types'
import { AdapterRejection, toIsoVersion } from '../../types'

export const WMS_VIEW = ['wms.view']

/** numeric columns arrive from Postgres as text; the wire format uses JSON numbers. */
export function num(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

export function numOr0(value: unknown): number {
  return num(value) ?? 0
}

export function iso(value: unknown): string | null {
  return toIsoVersion(value)
}

/** Full-precision UTC timestamp (same format as the existing adapters' cursor). */
export function tsSql(expr: string): string {
  return `to_char(${expr} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
}

type BaseRow = { id: string; updated_at: Date | string; deleted_at?: Date | string | null }

export function wire<R extends BaseRow>(row: R, fields: Record<string, unknown>): WireRecord {
  const version = toIsoVersion(row.updated_at) as string
  return { id: row.id, version, updatedAt: version, deletedAt: toIsoVersion(row.deleted_at ?? null), ...fields }
}

export type WmsReadAdapterConfig<R extends BaseRow> = {
  entityType: string
  /** Everything after `from`, e.g. `wms_warehouses r`. The alias must be `r`. */
  from: string
  /** Extra select columns (the core ones r.id, r.updated_at, r.deleted_at are always selected). */
  select: string
  /** Optional extra `where` fragment (no leading `and`). */
  where?: string
  /** SQL expression of the change time. Default: later of updated_at and deleted_at. */
  changedAt?: string
  /**
   * Per-request narrowing of the rows a caller may pull: an extra `and (...)` fragment (alias `r`) with its parameters, or null for all rows.
   * Rows that fall out of the fragment are simply not returned; the adapter must keep the rows a user just lost visible when the client needs to drop them.
   */
  restrict?(ctx: PullContext): Promise<{ sql: string; params: unknown[] } | null>
  toFields(row: R): Record<string, unknown>
}

/**
 * Pull-only adapter over one OM WMS table (soft-deleted rows come through with
 * `deletedAt`, contract §2). `load` returns only live rows, like the CRM adapters.
 */
export function readOnlyWmsAdapter<R extends BaseRow>(config: WmsReadAdapterConfig<R>): MobileSyncAdapter {
  const changedAt = config.changedAt ?? 'greatest(r.updated_at, coalesce(r.deleted_at, r.updated_at))'
  const scopeWhere = 'r.tenant_id = ? and r.organization_id = ?'
  const extra = config.where ? ` and (${config.where})` : ''
  const selectList = `r.id, r.updated_at, r.deleted_at${config.select ? `, ${config.select}` : ''}`

  const unsupported = (): never => {
    throw new Error(`${config.entityType} is read-only`)
  }

  return {
    entityType: config.entityType,
    readOnly: true,
    features: { read: WMS_VIEW, write: [] },

    async load(ctx: AdapterContext, serverId: string) {
      const rows = (await ctx.em.execute(
        `select ${selectList} from ${config.from}
          where r.id = ? and ${scopeWhere}${extra} and r.deleted_at is null`,
        [serverId, ctx.scope.tenantId, ctx.scope.organizationId],
      )) as R[]
      return rows[0] ? wire(rows[0], config.toFields(rows[0])) : null
    },

    create: unsupported,
    update: unsupported,
    delete: unsupported,

    async pullChanges(ctx: PullContext, after: PullPosition | null, limit: number): Promise<PullChange[]> {
      const restrict = config.restrict ? await config.restrict(ctx) : null
      const params: unknown[] = [ctx.scope.tenantId, ctx.scope.organizationId, ...(restrict?.params ?? [])]
      let afterSql = ''
      if (after) {
        afterSql = ` and (${changedAt}, r.id) > (?::timestamptz, ?::uuid)`
        params.push(after.ts, after.id)
      }
      params.push(limit)
      const rows = (await ctx.em.execute(
        `select ${selectList}, ${tsSql(changedAt)} as ts
           from ${config.from}
          where ${scopeWhere}${extra}${restrict ? ` and (${restrict.sql})` : ''}${afterSql}
          order by ${changedAt}, r.id
          limit ?`,
        params,
      )) as Array<R & { ts: string }>
      return rows.map((row) => ({ ts: row.ts, id: row.id, record: wire(row, config.toFields(row)) }))
    },
  }
}

/** Fields of the push payload that the client must not choose (contract §1). */
export function stripServerFields(payload: Record<string, unknown>, ...extra: string[]): Record<string, unknown> {
  const blocked = new Set(['tenantId', 'organizationId', 'performedBy', 'referenceId', 'idempotencyKey', ...extra])
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !blocked.has(key)))
}

export function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
}

/** Rejects (FORBIDDEN) unless the caller holds all `features`; `what` names the action for the message. */
export async function requireFeatures(ctx: AdapterContext, features: string[], what: string): Promise<void> {
  if (!(await ctx.authorize(features))) {
    throw new AdapterRejection('FORBIDDEN', `Missing permission for ${what} (${features.join(', ')})`)
  }
}

export const ALL_OPS: SyncOpType[] = ['create', 'update', 'delete']

/** OM commands return plain results; wraps `commandBus.execute` for adapters. */
export async function runCommand<TResult>(
  ctx: AdapterContext,
  commandId: string,
  input: Record<string, unknown>,
): Promise<TResult> {
  const { result } = await ctx.commandBus.execute<unknown, TResult>(commandId, { input, ctx: ctx.commandCtx })
  return result
}

/** Last-moment time given by the client, never in the future. */
export function clientTime(ctx: AdapterContext, explicit?: unknown): Date {
  const now = Date.now()
  for (const candidate of [explicit, ctx.clientTimestamp]) {
    if (typeof candidate !== 'string') continue
    const t = Date.parse(candidate)
    if (!Number.isNaN(t)) return new Date(Math.min(t, now))
  }
  return new Date(now)
}
