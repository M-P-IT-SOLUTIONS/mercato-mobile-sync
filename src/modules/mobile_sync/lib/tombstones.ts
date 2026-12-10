import type { EntityManager } from '@mikro-orm/postgresql'

export async function recordTombstone(
  em: EntityManager,
  input: { tenantId: string; organizationId: string; entityType: string; serverId: string },
) {
  await em.execute(
    `insert into mobile_sync_tombstones (tenant_id, organization_id, entity_type, server_id)
     values (?, ?, ?, ?) on conflict (tenant_id, entity_type, server_id) do nothing`,
    [input.tenantId, input.organizationId, input.entityType, input.serverId],
  )
}
