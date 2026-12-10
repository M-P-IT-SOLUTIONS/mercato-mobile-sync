import type { MobileSyncAdapter, WireRecord, PullContext, PullPosition, PullChange } from '../types'
import { toIsoVersion } from '../types'

type CustomerRow = {
  id: string
  kind: string
  display_name: string
  updated_at: Date | string
  deleted_at: Date | string | null
}

// Change time: the later of the last update and the soft delete.
const CHANGED_AT = 'greatest(c.updated_at, coalesce(c.deleted_at, c.updated_at))'

function toWire(row: CustomerRow): WireRecord {
  const version = toIsoVersion(row.updated_at) as string
  return {
    id: row.id,
    version,
    updatedAt: version,
    deletedAt: toIsoVersion(row.deleted_at),
    displayName: row.display_name,
    kind: row.kind,
  }
}

function readOnly(): never {
  throw new Error('customers.customer is read-only')
}

/**
 * customers.customer <-> OM CustomerEntity (customer_entities): read-only cache on
 * the phone, so offline users can pick a customer for a new comment. Customers are
 * soft-deleted in OM (deleted_at), so deletions come from the row itself.
 */
export const customerAdapter: MobileSyncAdapter = {
  entityType: 'customers.customer',
  readOnly: true,
  // The list mixes people and companies, so reading it needs both view features.
  features: { read: ['customers.people.view', 'customers.companies.view'], write: [] },

  async load(ctx, serverId) {
    const rows = (await ctx.em.execute(
      `select c.id, c.kind, c.display_name, c.updated_at, c.deleted_at
         from customer_entities c
        where c.id = ? and c.tenant_id = ? and c.organization_id = ? and c.deleted_at is null`,
      [serverId, ctx.scope.tenantId, ctx.scope.organizationId],
    )) as CustomerRow[]
    return rows[0] ? toWire(rows[0]) : null
  },

  create: readOnly,
  update: readOnly,
  delete: readOnly,

  async pullChanges(ctx: PullContext, after: PullPosition | null, limit: number): Promise<PullChange[]> {
    const params: unknown[] = [ctx.scope.tenantId, ctx.scope.organizationId]
    let afterSql = ''
    if (after) {
      afterSql = `and (${CHANGED_AT}, c.id) > (?::timestamptz, ?::uuid)`
      params.push(after.ts, after.id)
    }
    params.push(limit)
    const rows = (await ctx.em.execute(
      `select c.id, c.kind, c.display_name, c.updated_at, c.deleted_at,
              to_char(${CHANGED_AT} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as ts
         from customer_entities c
        where c.tenant_id = ? and c.organization_id = ? ${afterSql}
        order by ${CHANGED_AT}, c.id
        limit ?`,
      params,
    )) as Array<CustomerRow & { ts: string }>
    return rows.map((row) => ({ ts: row.ts, id: row.id, record: toWire(row) }))
  },
}
