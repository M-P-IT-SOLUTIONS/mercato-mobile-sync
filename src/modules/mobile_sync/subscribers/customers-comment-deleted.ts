import type { EntityManager } from '@mikro-orm/postgresql'
import { recordTombstone } from '../lib/tombstones'

// Catches every comment deletion, including ones made in the OM admin panel,
// so phones learn about them on the next pull.
export const metadata = {
  event: 'customers.comment.deleted',
  persistent: false,
  id: 'mobile_sync:customers-comment-deleted',
}

type Payload = { id?: string | null; tenantId?: string | null; organizationId?: string | null }
type Ctx = { resolve: <T = unknown>(name: string) => T }

export default async function handle(payload: Payload, ctx: Ctx): Promise<void> {
  const { id, tenantId, organizationId } = payload ?? {}
  if (!id || !tenantId || !organizationId) return
  const em = (ctx.resolve('em') as EntityManager).fork()
  await recordTombstone(em, { tenantId, organizationId, entityType: 'customers.comment', serverId: id })
}
