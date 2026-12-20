import type { AdapterContext, MobileSyncAdapter, PullChange, WireRecord } from '../../types'
import { AdapterRejection, toIsoVersion } from '../../types'
import { requireFeatures, clientTime, numOr0, runCommand, stripServerFields, WMS_VIEW } from './shared'

/**
 * wms.stock_op: one-off stock operations created on the phone (contract §3.4).
 * entityId (client UUID) is used as the OM `referenceId`, so a retry is idempotent on
 * the business level too. The record is immutable and kept in mobile_sync_stock_ops.
 */

type OpRow = {
  id: string
  kind: string
  movement_ids: string[] | null
  variance_qty: string | number | null
  created_at: Date | string
}

function toWire(row: OpRow): WireRecord {
  const version = toIsoVersion(row.created_at) as string
  return {
    id: row.id,
    version,
    updatedAt: version,
    deletedAt: null,
    kind: row.kind,
    movementIds: row.movement_ids ?? [],
    varianceQty: row.variance_qty === null || row.variance_qty === undefined ? null : numOr0(row.variance_qty),
  }
}

function defined(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined))
}

type Executed = { movementIds: string[]; varianceQty: number | null }

async function execute(ctx: AdapterContext, entityId: string, p: Record<string, unknown>): Promise<Executed> {
  const base = { tenantId: ctx.scope.tenantId, organizationId: ctx.scope.organizationId }
  const common = {
    referenceId: entityId,
    performedBy: ctx.scope.userId,
    performedAt: clientTime(ctx, p.performedAt),
  }
  // OM 0.10 checks features only on its HTTP routes; the commands used below do not.
  const required: Record<string, string> = {
    move: 'wms.adjust_inventory',
    adjust: 'wms.adjust_inventory',
    cycle_count: 'wms.cycle_count',
    receive: 'wms.receive_inventory',
  }
  const feature = typeof p.kind === 'string' ? required[p.kind] : undefined
  if (feature) await requireFeatures(ctx, [feature], `stock operation ${String(p.kind)}`)
  switch (p.kind) {
    case 'move': {
      const r = await runCommand<{ movementId: string }>(
        ctx,
        'wms.inventory.move',
        defined({
          ...base,
          ...common,
          warehouseId: p.warehouseId,
          fromLocationId: p.fromLocationId,
          toLocationId: p.toLocationId,
          catalogVariantId: p.catalogVariantId,
          lotId: p.lotId,
          serialNumber: p.serialNumber,
          quantity: p.quantity,
          type: p.movementType,
          reason: p.reason,
          reasonCode: p.reasonCode,
          referenceType: 'manual',
        }),
      )
      return { movementIds: r?.movementId ? [r.movementId] : [], varianceQty: null }
    }
    case 'adjust': {
      const r = await runCommand<{ movementId: string }>(
        ctx,
        'wms.inventory.adjust',
        defined({
          ...base,
          ...common,
          warehouseId: p.warehouseId,
          locationId: p.locationId,
          catalogVariantId: p.catalogVariantId,
          lotId: p.lotId,
          serialNumber: p.serialNumber,
          delta: p.delta,
          reason: p.reason,
          reasonCode: p.reasonCode,
          referenceType: 'manual',
        }),
      )
      return { movementIds: r?.movementId ? [r.movementId] : [], varianceQty: null }
    }
    case 'cycle_count': {
      const r = await runCommand<{ adjustmentDelta: string; movementId?: string | null }>(
        ctx,
        'wms.inventory.cycleCount',
        defined({
          ...base,
          ...common,
          warehouseId: p.warehouseId,
          locationId: p.locationId,
          catalogVariantId: p.catalogVariantId,
          lotId: p.lotId,
          serialNumber: p.serialNumber,
          countedQuantity: p.countedQuantity,
          autoAdjust: p.autoAdjust ?? true,
          reason: p.reason,
        }),
      )
      return {
        movementIds: r?.movementId ? [r.movementId] : [],
        varianceQty: r?.adjustmentDelta === undefined ? null : numOr0(r.adjustmentDelta),
      }
    }
    case 'receive': {
      const r = await runCommand<{ movementId: string }>(
        ctx,
        'wms.inventory.receive',
        defined({
          ...base,
          ...common,
          warehouseId: p.warehouseId,
          locationId: p.locationId,
          catalogVariantId: p.catalogVariantId,
          lotId: p.lotId,
          lotNumber: p.lotNumber,
          serialNumber: p.serialNumber,
          quantity: p.quantity,
          referenceType: p.referenceType ?? 'manual',
          receivedAt: p.receivedAt ? clientTime(ctx, p.receivedAt) : common.performedAt,
          reason: p.reason,
          reasonCode: p.reasonCode,
        }),
      )
      return { movementIds: r?.movementId ? [r.movementId] : [], varianceQty: null }
    }
    default:
      throw new AdapterRejection('VALIDATION_ERROR', `Unknown stock operation kind ${JSON.stringify(p.kind)}`, {
        field: 'kind',
      })
  }
}

function unsupported(): never {
  throw new AdapterRejection('UNSUPPORTED_OP', 'wms.stock_op is create-only')
}

export const stockOpAdapter: MobileSyncAdapter = {
  entityType: 'wms.stock_op',
  readOnly: false,
  features: { read: WMS_VIEW, write: WMS_VIEW },
  supportedOps: ['create'],

  async load(ctx, serverId) {
    const rows = (await ctx.em.execute(
      `select id, kind, movement_ids, variance_qty, created_at from mobile_sync_stock_ops
        where id = ? and tenant_id = ? and organization_id = ?`,
      [serverId, ctx.scope.tenantId, ctx.scope.organizationId],
    )) as OpRow[]
    return rows[0] ? toWire(rows[0]) : null
  },

  async create(ctx, payload) {
    const entityId = ctx.entityId
    if (!entityId) throw new Error('wms.stock_op create needs the client entityId')
    const p = stripServerFields(payload)
    const done = await execute(ctx, entityId, p)
    await ctx.em.execute(
      `insert into mobile_sync_stock_ops (id, tenant_id, organization_id, user_id, kind, movement_ids, variance_qty)
       values (?, ?, ?, ?, ?, ?::uuid[], ?)
       on conflict (id) do nothing`,
      [
        entityId,
        ctx.scope.tenantId,
        ctx.scope.organizationId,
        ctx.scope.userId,
        String(p.kind),
        `{${done.movementIds.join(',')}}`,
        done.varianceQty,
      ],
    )
    return entityId
  },

  update: unsupported,
  delete: unsupported,

  // Stock operations are push-only; the stock itself comes through wms.balance / wms.movement.
  async pullChanges(): Promise<PullChange[]> {
    return []
  },
}
