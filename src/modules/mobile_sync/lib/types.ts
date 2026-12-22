import type { EntityManager } from '@mikro-orm/postgresql'
import type { CommandBus, CommandRuntimeContext } from '@open-mercato/shared/lib/commands'

/** Record as sent to the mobile client (see docs/sync-contract.md §2–§3). */
export type WireRecord = {
  id: string
  version: string
  updatedAt: string
  deletedAt: string | null
  [field: string]: unknown
}

export type SyncScope = {
  tenantId: string
  organizationId: string
  userId: string
}

export type AdapterContext = {
  /** Transaction-bound EntityManager of the push operation (holds the record lock). */
  em: EntityManager
  commandBus: CommandBus
  commandCtx: CommandRuntimeContext
  scope: SyncScope
  /**
   * True when the caller holds all the given OM features. Adapters use it for per-action
   * permissions: OM 0.10 enforces features only on its HTTP routes, not inside commands,
   * so a command run from here would otherwise skip them.
   */
  authorize: (features: string[]) => Promise<boolean>
  /** opId of the push operation being processed (usable as an idempotency key). */
  opId?: string
  /** clientTimestamp of the operation (ISO string) as sent by the client, when present. */
  clientTimestamp?: string
  /** Client-side record id of the operation (`entityId` in the envelope). */
  entityId?: string
}

/**
 * Thrown by adapters for a deterministic, client-correctable problem. The core turns
 * it into a `rejected` result with this code (e.g. `VALIDATION_ERROR`, `UNSUPPORTED_OP`).
 */
export class AdapterRejection extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

export type SyncOpType = 'create' | 'update' | 'delete'

/**
 * One adapter per entityType. The sync core (idempotency, id mapping, locking,
 * version check, error mapping) is entity-agnostic; everything that depends on
 * the Open Mercato entity lives here. Other modules can add their own entity
 * types with `registerMobileSyncAdapter` (lib/registry.ts).
 */
export interface MobileSyncAdapter {
  entityType: string
  readOnly: boolean
  /** OM features the caller needs on top of `mobile_sync.sync` to pull (read) or push (write) this type. */
  features: { read: string[]; write: string[] }
  /**
   * Other feature sets that also allow pulling: the caller may read when it holds all of `features.read` OR all
   * features of any one set here (e.g. `wms.task`: `wms_ops.execute` for operators, `wms_ops.view` for managers).
   */
  readAlternatives?: string[][]
  /** Operations accepted by push. Default: all three. Others are `rejected` UNSUPPORTED_OP. */
  supportedOps?: SyncOpType[]
  /**
   * Whether `baseVersion` is compared with the current version for this operation
   * (default true). Command-style actions that are idempotent and validate the
   * state themselves (e.g. `wms.asn` close) may opt out.
   */
  requiresVersionCheck?(opType: SyncOpType, payload: Record<string, unknown>): boolean
  /** Current server state, or null when the record does not exist (or is deleted). */
  load(ctx: AdapterContext, serverId: string): Promise<WireRecord | null>
  /** Runs the OM create command, returns the server id assigned by OM. */
  create(ctx: AdapterContext, payload: Record<string, unknown>): Promise<string>
  update(ctx: AdapterContext, serverId: string, payload: Record<string, unknown>): Promise<void>
  delete(ctx: AdapterContext, serverId: string): Promise<void>
  /**
   * Live records changed strictly after `after`, ordered by (ts, serverId) ascending.
   * `ts` is a full-precision UTC timestamp string from Postgres (used for the cursor).
   * Deletions are not returned here: the core reads them from mobile_sync_tombstones.
   */
  pullChanges(ctx: PullContext, after: PullPosition | null, limit: number): Promise<PullChange[]>
}

export type PullContext = {
  em: EntityManager
  scope: SyncScope
  /** Same per-request feature check as in push (cached); lets an adapter narrow what a user may pull (e.g. `wms.task`: operators get own tasks only). */
  authorize?: (features: string[]) => Promise<boolean>
}
export type PullPosition = { ts: string; id: string }
export type PullChange = PullPosition & { record: WireRecord }

export function toIsoVersion(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}
