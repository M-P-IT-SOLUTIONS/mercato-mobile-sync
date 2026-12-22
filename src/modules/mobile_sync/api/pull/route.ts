import { z } from 'zod'
import type { EntityManager } from '@mikro-orm/postgresql'
import { getAuthFromRequest } from '@open-mercato/shared/lib/auth/server'
import { createRequestContainer } from '@open-mercato/shared/lib/di/container'
import type { OpenApiRouteDoc } from '@open-mercato/shared/lib/openapi'
import { resolveOrganizationScopeForRequest } from '@open-mercato/core/modules/directory/utils/organizationScope'
import { pull, PullError } from '../../lib/pull'
import { getMobileSyncAdapter } from '../../lib/registry'
import { makeAuthorizer } from '../../lib/authorize'

// The route needs the module's own feature; the requested entity type is then
// checked against its adapter's read features (403 FORBIDDEN).
export const metadata = {
  GET: { requireAuth: true, requireFeatures: ['mobile_sync.sync'] },
}

const querySchema = z.object({
  entityType: z.string().min(1),
  since: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
})

function requestError(status: number, code: string, message: string, details?: unknown) {
  return Response.json({ error: { code, message, ...(details ? { details } : {}) } }, { status })
}

export async function GET(req: Request) {
  const auth = await getAuthFromRequest(req)
  if (!auth?.tenantId || !auth.sub) return requestError(401, 'UNAUTHORIZED', 'Authentication required')

  const url = new URL(req.url)
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams))
  if (!parsed.success) return requestError(400, 'VALIDATION_ERROR', 'Invalid pull query', parsed.error.issues)

  const container = await createRequestContainer()
  let organizationScope = null
  try {
    organizationScope = await resolveOrganizationScopeForRequest({ container, auth, request: req })
  } catch {
    organizationScope = null
  }
  const organizationId = organizationScope?.selectedId ?? auth.orgId ?? null
  if (!organizationId) return requestError(400, 'ORGANIZATION_REQUIRED', 'Organization scope required')

  const adapter = getMobileSyncAdapter(parsed.data.entityType)
  const authorize = makeAuthorizer(container, String(auth.sub), { tenantId: auth.tenantId, organizationId })
  if (adapter) {
    let allowed = await authorize(adapter.features.read)
    for (const alternative of adapter.readAlternatives ?? []) {
      if (allowed) break
      allowed = await authorize(alternative)
    }
    if (!allowed) {
      return requestError(403, 'FORBIDDEN', `Missing permission to read ${adapter.entityType}`)
    }
  }

  const em = (container.resolve('em') as EntityManager).fork()
  try {
    const result = await pull(
      em,
      { tenantId: auth.tenantId, organizationId, userId: String(auth.sub) },
      parsed.data.entityType,
      parsed.data.since ?? null,
      parsed.data.limit,
      authorize,
    )
    return Response.json(result)
  } catch (error) {
    if (error instanceof PullError) return requestError(error.status, error.code, error.message)
    throw error
  }
}

export const openApi: OpenApiRouteDoc = {
  tag: 'MobileSync',
  summary: 'Mobile offline sync: pull',
  methods: {
    GET: {
      summary: 'Records changed after the cursor, including deletions (tombstones)',
      tags: ['MobileSync'],
      responses: [
        {
          status: 200,
          description: 'One page of changes',
          schema: z.object({ items: z.array(z.any()), nextCursor: z.string().nullable(), hasMore: z.boolean() }),
        },
      ],
    },
  },
}
