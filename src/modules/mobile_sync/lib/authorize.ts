import type { AwilixContainer } from 'awilix'

type RbacService = {
  userHasAllFeatures: (
    userId: string,
    required: string[],
    scope: { tenantId: string; organizationId: string },
  ) => Promise<boolean>
}

/**
 * Per-request feature check backed by OM's RBAC service. Results are cached per
 * feature set, so a push with many operations of one type asks RBAC once.
 */
export function makeAuthorizer(
  container: AwilixContainer,
  userId: string,
  scope: { tenantId: string; organizationId: string },
): (features: string[]) => Promise<boolean> {
  const rbac = container.resolve('rbacService') as RbacService
  const cache = new Map<string, Promise<boolean>>()
  return (features) => {
    if (!features.length) return Promise.resolve(true)
    const key = [...features].sort().join('|')
    let result = cache.get(key)
    if (!result) {
      result = rbac.userHasAllFeatures(userId, features, scope)
      cache.set(key, result)
    }
    return result
  }
}
