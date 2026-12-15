import type { MobileSyncAdapter } from './types'
import { customerCommentAdapter } from './adapters/customerComment'
import { customerAdapter } from './adapters/customer'
import { wmsReadOnlyAdapters } from './adapters/wms/readOnly'
import { wmsOperationalAdapters } from './adapters/wms/operational'
import { stockOpAdapter } from './adapters/wms/stockOp'

/** Adapter registry. A new entity type = a new adapter here; the core stays unchanged. */
const adapters = new Map<string, MobileSyncAdapter>()

export function registerMobileSyncAdapter(adapter: MobileSyncAdapter) {
  adapters.set(adapter.entityType, adapter)
}

export function getMobileSyncAdapter(entityType: string): MobileSyncAdapter | null {
  return adapters.get(entityType) ?? null
}

registerMobileSyncAdapter(customerCommentAdapter)
registerMobileSyncAdapter(customerAdapter)

for (const adapter of [...wmsReadOnlyAdapters, ...wmsOperationalAdapters, stockOpAdapter]) {
  registerMobileSyncAdapter(adapter)
}
