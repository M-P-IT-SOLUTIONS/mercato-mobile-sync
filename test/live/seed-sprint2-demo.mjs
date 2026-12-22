// Seeds the Sprint II demo of the universal warehouse tasks in a running Open Mercato (docs/wms-tasks-contract.md).
// Usage: node test/live/seed-sprint2-demo.mjs [http://localhost:3000]
//
// Needs the accounts of seed-putaway-demo.mjs (supervisor@acme.com / operator@acme.com, password `Demo-Wms-2026!`).
// Creates, in warehouse DEMO (codes DEMO-*), one ready-to-run task of EVERY type, assigned to operator@acme.com,
// so the phone has something to do for each flow, and a few unassigned ones for the supervisor to hand out in the web panel:
//   - receiving + (after it is done on the phone) the quality follow-up, for a fresh ASN DEMO-S2-xxxxxx (2 lines);
//   - picking for a sales order of the demo data (OM already reserved nothing for it, so the script reserves the goods
//     like OM does on `sales.order.confirmed`), then packing (follow-up) and dispatch are created in the web wizard
//     once the operator finishes the previous step (a dispatch needs finished packages);
//   - a transfer of one item and a transfer of a pallet (second one needs a manager approval: restricted zone).
// Every run adds a fresh set (new references); accounts, warehouse and locations are reused.
import { randomUUID } from 'node:crypto'

const BASE = process.argv.find((a) => a.startsWith('http')) ?? 'http://localhost:3000'
const ROLE_PASSWORD = 'Demo-Wms-2026!'

async function call(method, path, { token, json, form } = {}) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  let body
  if (json) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(json)
  }
  if (form) body = form
  const res = await fetch(BASE + path, { method, headers, body })
  const text = await res.text()
  try {
    return { status: res.status, data: JSON.parse(text) }
  } catch {
    return { status: res.status, data: text }
  }
}
async function login(email, password = 'secret') {
  const form = new FormData()
  form.set('email', email)
  form.set('password', password)
  form.set('remember', 'true')
  return (await call('POST', '/api/auth/login', { form })).data?.token ?? null
}
const claims = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
const items = (r) => r.data?.items ?? r.data?.data ?? []
const fail = (msg, detail) => {
  console.error('ERROR: ' + msg + (detail === undefined ? '' : '\n' + JSON.stringify(detail, null, 2)))
  process.exit(1)
}

const admin = await login('admin@acme.com')
if (!admin) fail(`admin login failed (is OM running on ${BASE}?)`)
const supervisor = await login('supervisor@acme.com', ROLE_PASSWORD)
const operator = await login('operator@acme.com', ROLE_PASSWORD)
if (!supervisor || !operator) fail('supervisor@acme.com / operator@acme.com missing: run test/live/seed-putaway-demo.mjs first')
const operatorId = claims(operator).sub

async function ensure(path, query, match, body) {
  const found = items(await call('GET', `${path}?${query}`, { token: admin })).find(match)
  if (found) return found.id
  const r = await call('POST', path, { token: admin, json: body })
  if (r.status >= 300) fail(`POST ${path}`, r)
  return r.data.id ?? r.data.result?.id
}

// ---- warehouse and locations ----------------------------------------------------------------
console.log('\n# Warehouse DEMO and locations')
const whId = await ensure('/api/wms/warehouses', 'pageSize=100&search=DEMO', (w) => w.code === 'DEMO', { name: 'Magazyn Demo', code: 'DEMO', isActive: true, isPrimary: false })
const loc = {}
for (const [code, type] of [['DEMO-STG', 'staging'], ['DEMO-A-01', 'bin'], ['DEMO-A-02', 'bin'], ['DEMO-A-03', 'bin'], ['DEMO-PICK', 'staging'], ['DEMO-OUT', 'dock'], ['DEMO-Q', 'bin']]) {
  loc[code] = await ensure('/api/wms/locations', `pageSize=100&warehouseId=${whId}`, (l) => l.code === code, { warehouseId: whId, code, type, isActive: true })
}
console.log('  ', whId, loc)

const skuPull = await call('GET', '/api/mobile_sync/pull?entityType=wms.sku&limit=200', { token: admin })
const skus = (skuPull.data?.items ?? []).filter((s) => !s.deletedAt && s.isActive && !/^SERV/.test(s.sku ?? ''))
if (skus.length < 2) fail('not enough active SKUs in the catalog', skus.length)
const [s1, s2] = skus

// ---- stock for picking and transfers ---------------------------------------------------------
console.log('\n# Stock in DEMO-A-01 / DEMO-A-02')
for (const [code, sku, quantity] of [['DEMO-A-01', s1, 30], ['DEMO-A-01', s2, 30], ['DEMO-A-02', s1, 12]]) {
  const r = await call('POST', '/api/mobile_sync/push', {
    token: admin,
    json: { operations: [{ opId: randomUUID(), opType: 'create', entityType: 'wms.stock_op', entityId: randomUUID(), baseVersion: null, clientTimestamp: new Date().toISOString(), payload: { kind: 'receive', warehouseId: whId, catalogVariantId: sku.id, locationId: loc[code], quantity, reason: 'sprint II demo seed' } }] },
  })
  if (r.data?.results?.[0]?.status !== 'applied') fail(`stock seed ${code} ${sku.sku}`, r.data)
  console.log(`   ${code}  ${sku.sku}  +${quantity}`)
}

const web = (token, method, path, json) => call(method, `/api/wms_ops${path}`, { token, json })
const created = []
async function create(label, body) {
  const r = await web(supervisor, 'POST', '/tasks', body)
  if (r.status !== 201) fail(`create ${label}`, r)
  created.push({ label, reference: r.data.reference, id: r.data.id, taskType: body.taskType, assigned: !!body.assignedTo })
  return r.data
}

// ---- receiving (quality follows on completion) ----------------------------------------------
console.log('\n# receiving -> quality')
const reference = 'DEMO-S2-' + randomUUID().slice(0, 6).toUpperCase()
const asn = await call('POST', '/api/wms/asns', {
  token: admin,
  json: { warehouseId: whId, status: 'in_transit', expectedAt: new Date(Date.now() + 3600_000).toISOString(), referenceNumber: reference, lines: [{ catalogVariantId: s1.id, expectedQty: 6, targetStagingLocationId: loc['DEMO-STG'] }, { catalogVariantId: s2.id, expectedQty: 4, targetStagingLocationId: loc['DEMO-STG'] }] },
})
const asnId = asn.data?.id ?? asn.data?.asnId ?? asn.data?.result?.asnId
if (asn.status >= 300 || !asnId) fail('ASN create failed', asn)
await create(`receiving of ASN ${reference}`, { taskType: 'receiving', warehouseId: whId, asnId, stagingLocationId: loc['DEMO-STG'], assignedTo: operatorId, expectedPallets: 1, carrier: 'DB Schenker', expectedVehiclePlate: 'WX 12345', priority: 3 })

// ---- picking for a sales order ----------------------------------------------------------------
console.log('\n# picking for a sales order (-> packing -> dispatch)')
const orders = (await web(supervisor, 'GET', '/lookups/sales-orders?pageSize=20')).data?.items ?? []
const order = orders[0]
if (order) {
  const old = items(await call('GET', `/api/wms/inventory/reservations?sourceType=order&sourceId=${order.id}&status=active&pageSize=100`, { token: admin })).filter((r) => (r.warehouse_id ?? r.warehouseId) === whId)
  for (const r of old) await call('POST', '/api/wms/inventory/release', { token: admin, json: { reservationId: r.id, reason: 'sprint II demo reseed' } })
  const rsv = await call('POST', '/api/wms/inventory/reserve', { token: admin, json: { warehouseId: whId, catalogVariantId: s1.id, quantity: 6, sourceType: 'order', sourceId: order.id } })
  if (rsv.status >= 300) console.log('  (reservation for the order failed, the picking still works)', rsv.status, JSON.stringify(rsv.data))
}
await create(`picking${order ? ' for ' + order.number : ''}`, {
  taskType: 'picking', warehouseId: whId, ...(order ? { salesOrderId: order.id } : {}), pickToLocationId: loc['DEMO-PICK'], outboundLocationId: loc['DEMO-OUT'], assignedTo: operatorId,
  lines: [{ variantId: s1.id, quantity: 5, fromLocationId: loc['DEMO-A-01'] }, { variantId: s2.id, quantity: 2, fromLocationId: loc['DEMO-A-01'] }],
})

// ---- transfers ---------------------------------------------------------------------------------
console.log('\n# transfers')
await create('transfer of one item DEMO-A-01 -> DEMO-A-03', { taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: loc['DEMO-A-01'], toLocationId: loc['DEMO-A-03'], lines: [{ variantId: s2.id, quantity: 3 }], assignedTo: operatorId })
await create('transfer of a pallet to the quarantine bin (needs approval), unassigned', { taskType: 'transfer', warehouseId: whId, unit: 'pallet', palletCode: 'PAL-' + randomUUID().slice(0, 6).toUpperCase(), fromLocationId: loc['DEMO-A-02'], toLocationId: loc['DEMO-Q'], lines: [{ variantId: s1.id, quantity: 12 }], requireApproval: true })

console.log('\nCreated tasks:')
for (const t of created) console.log(`   ${t.reference.padEnd(20)} ${t.taskType.padEnd(10)} ${t.assigned ? 'assigned to operator@acme.com' : 'unassigned'}  ${t.label}`)
console.log(`
Next:
  - phone (operator@acme.com / ${ROLE_PASSWORD}): "Zadania" lists the assigned tasks; receiving, picking and the item transfer can be done now.
    Completing receiving creates the quality task, completing picking creates the packing task (both unassigned: assign them in the web panel).
  - web panel (supervisor@acme.com): hand out the follow-up tasks, approve the pallet transfer / discrepancies (the approver must differ from the performer),
    create the dispatch from the ready packages (the wizard lists them after packing).`)
