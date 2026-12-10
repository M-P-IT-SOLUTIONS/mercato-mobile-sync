import type { ModuleSetupConfig } from '@open-mercato/shared/modules/setup'

// Mobile users are regular staff, so admins and employees may sync by default.
// What each of them can sync is still limited by the adapters' own OM features.
// Existing tenants pick this up via `yarn mercato auth sync-role-acls`.
export const setup: ModuleSetupConfig = {
  defaultRoleFeatures: {
    superadmin: ['mobile_sync.*'],
    admin: ['mobile_sync.*'],
    employee: ['mobile_sync.sync'],
  },
}

export default setup
