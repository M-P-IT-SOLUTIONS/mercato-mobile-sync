import type { AdapterContext, MobileSyncAdapter } from '../../types'
import { AdapterRejection } from '../../types'
import { clientTime, iso, num, numOr0, readOnlyWmsAdapter, runCommand, stripServerFields, WMS_VIEW } from './shared'

/**
 * Operational WMS entities with command-style push (contract §3.1–§3.3):
 * `update` carries `payload.action` and the OM command does the work.
 */

type Row = Record<string, any> & { id: string; updated_at: Date | string; deleted_at?: Date | string | null }

function scoped(ctx: AdapterContext, extra: Record<string, unknown>) {
  return { tenantId: ctx.scope.tenantId, organizationId: ctx.scope.organizationId, ...extra }
}

/** Drops null/undefined values: OM zod schemas treat optional fields as "absent", not "null". */
function defined(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined))
}

function unsupported(): never {
  throw new AdapterRejection('UNSUPPORTED_OP', 'Operation is not supported for this entity type')
}

function unknownAction(entityType: string, action: unknown): never {
  throw new AdapterRejection('VALIDATION_ERROR', `Unknown action ${JSON.stringify(action)} for ${entityType}`, {
    field: 'action',
  })
}

// ---------------------------------------------------------------- putaway --

const putawayBase = readOnlyWmsAdapter<Row>({
  entityType: 'wms.putaway_task',
  from: 'wms_putaway_tasks r',
  select:
    'r.warehouse_id, r.source_location_id, r.target_location_id, r.catalog_variant_id, r.lot_id, r.serial_number, r.quantity, r.status, r.assigned_to, r.priority',
  toFields: (r) => ({
    warehouseId: r.warehouse_id,
    sourceLocationId: r.source_location_id,
    targetLocationId: r.target_location_id ?? null,
    catalogVariantId: r.catalog_variant_id,
    lotId: r.lot_id ?? null,
    serialNumber: r.serial_number ?? null,
    quantity: numOr0(r.quantity),
    status: r.status,
    assignedTo: r.assigned_to ?? null,
    priority: numOr0(r.priority),
  }),
})

export const putawayTaskAdapter: MobileSyncAdapter = {
  ...putawayBase,
  readOnly: false,
  features: { read: WMS_VIEW, write: WMS_VIEW },
  supportedOps: ['update'],
  create: unsupported,
  delete: unsupported,
  async update(ctx, serverId, payload) {
    const p = stripServerFields(payload)
    switch (p.action) {
      case 'assign':
        await runCommand(ctx, 'wms.putaway-tasks.assign', scoped(ctx, { id: serverId, assignedTo: p.assignedTo ?? ctx.scope.userId }))
        return
      case 'start':
        await runCommand(ctx, 'wms.putaway-tasks.start', scoped(ctx, { id: serverId }))
        return
      case 'cancel':
        await runCommand(ctx, 'wms.putaway-tasks.cancel', scoped(ctx, { id: serverId }))
        return
      case 'complete':
        await runCommand(
          ctx,
          'wms.putaway-tasks.complete',
          scoped(
            ctx,
            defined({
              id: serverId,
              confirmedQuantity: p.confirmedQuantity,
              targetLocationId: p.targetLocationId,
              lotId: p.lotId,
              reason: p.reason,
              performedBy: ctx.scope.userId,
              performedAt: clientTime(ctx, p.performedAt),
            }),
          ),
        )
        return
      default:
        return unknownAction('wms.putaway_task', p.action)
    }
  },
}

// -------------------------------------------------------- receiving line --

const receivingLineBase = readOnlyWmsAdapter<Row>({
  entityType: 'wms.receiving_line',
  from: 'wms_receiving_lines r',
  select:
    'r.asn_id, r.catalog_variant_id, r.expected_qty, r.received_qty, r.lot_number, r.serial_numbers, r.qc_status, r.target_staging_location_id, r.rejection_reason',
  toFields: (r) => ({
    asnId: r.asn_id,
    catalogVariantId: r.catalog_variant_id,
    expectedQty: numOr0(r.expected_qty),
    receivedQty: numOr0(r.received_qty),
    lotNumber: r.lot_number ?? null,
    serialNumbers: Array.isArray(r.serial_numbers) ? r.serial_numbers : null,
    qcStatus: r.qc_status,
    targetStagingLocationId: r.target_staging_location_id ?? null,
    rejectionReason: r.rejection_reason ?? null,
  }),
})

export const receivingLineAdapter: MobileSyncAdapter = {
  ...receivingLineBase,
  readOnly: false,
  features: { read: WMS_VIEW, write: WMS_VIEW },
  supportedOps: ['update'],
  create: unsupported,
  delete: unsupported,
  async update(ctx, serverId, payload) {
    const p = stripServerFields(payload)
    if (p.action !== 'receive') return unknownAction('wms.receiving_line', p.action)
    const rows = (await ctx.em.execute(
      'select asn_id from wms_receiving_lines where id = ? and tenant_id = ? and organization_id = ? and deleted_at is null',
      [serverId, ctx.scope.tenantId, ctx.scope.organizationId],
    )) as Array<{ asn_id: string }>
    const asnId = rows[0]?.asn_id
    if (!asnId) throw new AdapterRejection('VALIDATION_ERROR', 'Receiving line not found')
    await runCommand(
      ctx,
      'wms.asns.receive-line',
      scoped(
        ctx,
        defined({
          asnId,
          lineId: serverId,
          receivedQty: p.receivedQty,
          targetReceivedQty: p.targetReceivedQty,
          qcStatus: p.qcStatus,
          targetStagingLocationId: p.targetStagingLocationId,
          lotId: p.lotId,
          lotNumber: p.lotNumber,
          serialNumbers: p.serialNumbers,
          rejectionReason: p.rejectionReason,
          idempotencyKey: ctx.opId,
          performedBy: ctx.scope.userId,
          receivedAt: p.receivedAt ? clientTime(ctx, p.receivedAt) : clientTime(ctx),
        }),
      ),
    )
  },
}

// -------------------------------------------------------------------- asn --

const asnBase = readOnlyWmsAdapter<Row>({
  entityType: 'wms.asn',
  from: 'wms_asns r',
  select: 'r.warehouse_id, r.vendor_id, r.status, r.expected_at, r.reference_number, r.notes',
  toFields: (r) => ({
    warehouseId: r.warehouse_id,
    vendorId: r.vendor_id ?? null,
    status: r.status,
    expectedAt: iso(r.expected_at),
    referenceNumber: r.reference_number ?? null,
    notes: r.notes ?? null,
  }),
})

export const asnAdapter: MobileSyncAdapter = {
  ...asnBase,
  readOnly: false,
  features: { read: WMS_VIEW, write: WMS_VIEW },
  supportedOps: ['update'],
  create: unsupported,
  delete: unsupported,
  // Receiving lines bump the ASN version, so a `close` queued after offline receipts would
  // always look stale. The command is idempotent and checks the ASN state itself.
  requiresVersionCheck: (_opType, payload) => payload.action !== 'close',
  async update(ctx, serverId, payload) {
    const p = stripServerFields(payload)
    if (p.action !== 'close') return unknownAction('wms.asn', p.action)
    await runCommand(ctx, 'wms.asns.close', scoped(ctx, defined({ id: serverId, closeWhenShort: p.closeWhenShort })))
  },
}

export const wmsOperationalAdapters: MobileSyncAdapter[] = [putawayTaskAdapter, receivingLineAdapter, asnAdapter]

// keep helpers referenced for tree-shaking-free builds
void num
