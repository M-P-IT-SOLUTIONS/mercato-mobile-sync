import type { MobileSyncAdapter } from '../../types'
import { iso, num, numOr0, readOnlyWmsAdapter } from './shared'

/** Pull-only WMS reference data and history (contract §2). */

type Row = Record<string, any> & { id: string; updated_at: Date | string; deleted_at?: Date | string | null }

export const warehouseAdapter = readOnlyWmsAdapter<Row>({
  entityType: 'wms.warehouse',
  from: 'wms_warehouses r',
  select: 'r.code, r.name, r.is_active, r.is_primary, r.address_line1, r.city, r.postal_code, r.country, r.timezone',
  toFields: (r) => ({
    code: r.code,
    name: r.name,
    isActive: r.is_active,
    isPrimary: r.is_primary,
    addressLine1: r.address_line1 ?? null,
    city: r.city ?? null,
    postalCode: r.postal_code ?? null,
    country: r.country ?? null,
    timezone: r.timezone ?? null,
  }),
})

export const zoneAdapter = readOnlyWmsAdapter<Row>({
  entityType: 'wms.zone',
  from: 'wms_warehouse_zones r',
  select: 'r.warehouse_id, r.code, r.name, r.priority',
  toFields: (r) => ({ warehouseId: r.warehouse_id, code: r.code, name: r.name, priority: numOr0(r.priority) }),
})

export const locationAdapter = readOnlyWmsAdapter<Row>({
  entityType: 'wms.location',
  from: 'wms_warehouse_locations r',
  select: 'r.warehouse_id, r.code, r.type, r.parent_id, r.is_active, r.capacity_units, r.capacity_weight',
  toFields: (r) => ({
    warehouseId: r.warehouse_id,
    code: r.code,
    type: r.type,
    parentId: r.parent_id ?? null,
    isActive: r.is_active,
    capacityUnits: num(r.capacity_units),
    capacityWeight: num(r.capacity_weight),
  }),
})

// Variant + product name + inventory profile (the variant's own profile wins over the product-level one).
const SKU_FROM = `catalog_product_variants r
  join catalog_products p on p.id = r.product_id
  left join lateral (
    select pp.* from wms_product_inventory_profiles pp
     where pp.tenant_id = r.tenant_id and pp.organization_id = r.organization_id and pp.deleted_at is null
       and (pp.catalog_variant_id = r.id or (pp.catalog_variant_id is null and pp.catalog_product_id = r.product_id))
     order by (pp.catalog_variant_id is not null) desc, pp.updated_at desc
     limit 1
  ) pr on true`

export const skuAdapter = readOnlyWmsAdapter<Row>({
  entityType: 'wms.sku',
  from: SKU_FROM,
  select: `r.product_id, r.sku, coalesce(nullif(r.name, ''), p.title) as name, r.barcode, r.is_active,
           pr.default_uom, pr.track_lot, pr.track_serial, pr.track_expiration, pr.default_strategy,
           pr.reorder_point, pr.safety_stock`,
  // updated_at of the variant is what `wire` shows; the cursor moves with the latest of variant, product, profile.
  changedAt: `greatest(r.updated_at, p.updated_at, coalesce(pr.updated_at, r.updated_at), coalesce(r.deleted_at, r.updated_at))`,
  toFields: (r) => ({
    productId: r.product_id,
    sku: r.sku ?? null,
    name: r.name ?? null,
    barcode: r.barcode ?? null,
    isActive: r.is_active,
    defaultUom: r.default_uom ?? null,
    trackLot: r.track_lot ?? false,
    trackSerial: r.track_serial ?? false,
    trackExpiration: r.track_expiration ?? false,
    defaultStrategy: r.default_strategy ?? null,
    reorderPoint: numOr0(r.reorder_point),
    safetyStock: numOr0(r.safety_stock),
  }),
})

export const lotAdapter = readOnlyWmsAdapter<Row>({
  entityType: 'wms.lot',
  from: 'wms_inventory_lots r',
  select: 'r.catalog_variant_id, r.sku, r.lot_number, r.batch_number, r.manufactured_at, r.best_before_at, r.expires_at, r.status',
  toFields: (r) => ({
    catalogVariantId: r.catalog_variant_id,
    sku: r.sku,
    lotNumber: r.lot_number,
    batchNumber: r.batch_number ?? null,
    manufacturedAt: iso(r.manufactured_at),
    bestBeforeAt: iso(r.best_before_at),
    expiresAt: iso(r.expires_at),
    status: r.status,
  }),
})

export const balanceAdapter = readOnlyWmsAdapter<Row>({
  entityType: 'wms.balance',
  from: 'wms_inventory_balances r',
  select:
    'r.warehouse_id, r.location_id, r.catalog_variant_id, r.lot_id, r.serial_number, r.quantity_on_hand, r.quantity_reserved, r.quantity_allocated, r.quantity_available',
  toFields: (r) => ({
    warehouseId: r.warehouse_id,
    locationId: r.location_id,
    catalogVariantId: r.catalog_variant_id,
    lotId: r.lot_id ?? null,
    serialNumber: r.serial_number ?? null,
    quantityOnHand: numOr0(r.quantity_on_hand),
    quantityReserved: numOr0(r.quantity_reserved),
    quantityAllocated: numOr0(r.quantity_allocated),
    quantityAvailable: numOr0(r.quantity_available),
  }),
})

export const reservationAdapter = readOnlyWmsAdapter<Row>({
  entityType: 'wms.reservation',
  from: 'wms_inventory_reservations r',
  select: 'r.warehouse_id, r.catalog_variant_id, r.lot_id, r.serial_number, r.quantity, r.source_type, r.source_id, r.expires_at, r.status',
  toFields: (r) => ({
    warehouseId: r.warehouse_id,
    catalogVariantId: r.catalog_variant_id,
    lotId: r.lot_id ?? null,
    serialNumber: r.serial_number ?? null,
    quantity: numOr0(r.quantity),
    sourceType: r.source_type,
    sourceId: r.source_id,
    expiresAt: iso(r.expires_at),
    status: r.status,
  }),
})

export const movementAdapter = readOnlyWmsAdapter<Row>({
  entityType: 'wms.movement',
  from: 'wms_inventory_movements r',
  select:
    'r.warehouse_id, r.location_from_id, r.location_to_id, r.catalog_variant_id, r.lot_id, r.serial_number, r.quantity, r.type, r.reference_type, r.reference_id, r.performed_by, r.performed_at, r.received_at, r.reason, r.reason_code',
  toFields: (r) => ({
    warehouseId: r.warehouse_id,
    locationFromId: r.location_from_id ?? null,
    locationToId: r.location_to_id ?? null,
    catalogVariantId: r.catalog_variant_id,
    lotId: r.lot_id ?? null,
    serialNumber: r.serial_number ?? null,
    quantity: numOr0(r.quantity),
    type: r.type,
    referenceType: r.reference_type,
    referenceId: r.reference_id,
    performedBy: r.performed_by,
    performedAt: iso(r.performed_at),
    receivedAt: iso(r.received_at),
    reason: r.reason ?? null,
    reasonCode: r.reason_code ?? null,
  }),
})

export const wmsReadOnlyAdapters: MobileSyncAdapter[] = [
  warehouseAdapter,
  zoneAdapter,
  locationAdapter,
  skuAdapter,
  lotAdapter,
  balanceAdapter,
  reservationAdapter,
  movementAdapter,
]
