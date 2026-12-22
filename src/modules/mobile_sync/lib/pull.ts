import type { EntityManager } from '@mikro-orm/postgresql'
import { getMobileSyncAdapter } from './registry'
import type { PullChange, PullPosition, SyncScope, WireRecord } from './types'

export type PullResponse = { items: WireRecord[]; nextCursor: string | null; hasMore: boolean }

export class PullError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

// Cursor = base64url("<ts>|<id>"). Opaque for the client (contract §4).
export function encodeCursor(position: PullPosition): string {
  return Buffer.from(`${position.ts}|${position.id}`, 'utf8').toString('base64url')
}

export function decodeCursor(cursor: string | null | undefined): PullPosition | null {
  if (!cursor) return null
  const [ts, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|')
  if (!ts || !id || Number.isNaN(Date.parse(ts)) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new PullError(400, 'INVALID_CURSOR', 'Invalid cursor')
  }
  return { ts, id }
}

function compare(a: PullPosition, b: PullPosition): number {
  // ts strings share one fixed-width UTC format, so string order = time order.
  if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Current state of records changed after the cursor, plus tombstones, merged in
 * (ts, id) order. Server ids are translated back to the client ids the phone uses.
 */
export async function pull(
  em: EntityManager,
  scope: SyncScope,
  entityType: string,
  cursor: string | null,
  limit: number,
  authorize?: (features: string[]) => Promise<boolean>,
): Promise<PullResponse> {
  const adapter = getMobileSyncAdapter(entityType)
  if (!adapter) throw new PullError(400, 'UNKNOWN_ENTITY_TYPE', `Unknown entityType ${entityType}`)
  const after = decodeCursor(cursor)

  const live = await adapter.pullChanges({ em, scope, authorize }, after, limit + 1)

  const params: unknown[] = [scope.tenantId, scope.organizationId, entityType]
  let afterSql = ''
  if (after) {
    afterSql = 'and (deleted_at, server_id) > (?::timestamptz, ?::uuid)'
    params.push(after.ts, after.id)
  }
  params.push(limit + 1)
  const tombstoneRows = (await em.execute(
    `select server_id as id,
            to_char(deleted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as ts
       from mobile_sync_tombstones
      where tenant_id = ? and organization_id = ? and entity_type = ? ${afterSql}
      order by deleted_at, server_id
      limit ?`,
    params,
  )) as Array<{ id: string; ts: string }>
  const tombstones: PullChange[] = tombstoneRows.map((row) => {
    const at = new Date(row.ts).toISOString()
    return { ts: row.ts, id: row.id, record: { id: row.id, version: at, updatedAt: at, deletedAt: at } }
  })

  const merged = [...live, ...tombstones].sort(compare)
  const page = merged.slice(0, limit)
  const hasMore = merged.length > limit

  const serverIds = Array.from(new Set(page.map((change) => change.id)))
  const clientIds = new Map<string, string>()
  if (serverIds.length) {
    const rows = (await em.execute(
      `select server_id, client_id from mobile_sync_id_map
        where tenant_id = ? and entity_type = ? and server_id in (${serverIds.map(() => '?').join(', ')})`,
      [scope.tenantId, entityType, ...serverIds],
    )) as Array<{ server_id: string; client_id: string }>
    for (const row of rows) clientIds.set(row.server_id, row.client_id)
  }

  const last = page[page.length - 1]
  return {
    items: page.map((change) => ({ ...change.record, id: clientIds.get(change.id) ?? change.id })),
    nextCursor: last ? encodeCursor(last) : cursor ?? null,
    hasMore,
  }
}
