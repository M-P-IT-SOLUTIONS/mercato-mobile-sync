// Live checks of the WMS adapters of mobile_sync (docs/wms-sync-contract.md).
// Usage: node scripts/mobile-sync-wms-check.mjs [http://localhost:3000]
// Needs: OM with the `wms` and `mobile_sync` modules, demo accounts admin@acme.com / employee@acme.com and the
// WMS role accounts supervisor@acme.com / operator@acme.com (password `Demo-Wms-2026!`; create them with seed-putaway-demo.mjs).
// Self-contained and repeatable: seeds its own warehouse/locations (codes MSYNC-*) through the standard
// OM WMS API and uses fresh UUIDs for every operation.
import { randomUUID } from 'node:crypto'

const BASE = process.argv[2] ?? 'http://localhost:3000'
let passed = 0
let failed = 0
const failures = []
function check(name, condition, detail) {
  if (condition) {
    passed++
    console.log(`  ok   ${name}`)
  } else {
    failed++
    failures.push(name)
    console.log(`  FAIL ${name}${detail === undefined ? '' : '  -> ' + JSON.stringify(detail)}`)
  }
}
const section = (title) => console.log(`\n### ${title}`)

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
  const r = await call('POST', '/api/auth/login', { form })
  return r.data?.token ?? null
}

const admin = await login('admin@acme.com')
if (!admin) throw new Error('admin login failed (is OM running on ' + BASE + '?)')
const employee = await login('employee@acme.com')
const supervisor = await login('supervisor@acme.com', 'Demo-Wms-2026!')
const operator = await login('operator@acme.com', 'Demo-Wms-2026!')
const userIdOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub

const push = (token, ...operations) => call('POST', '/api/mobile_sync/push', { token, json: { operations } })
const pull = (token, entityType, params = {}) => {
  const q = new URLSearchParams({ entityType, ...params })
  return call('GET', `/api/mobile_sync/pull?${q}`, { token })
}
async function pullAll(token, entityType, pageSize = 100) {
  const items = []
  let cursor
  for (let i = 0; i < 200; i++) {
    const r = await pull(token, entityType, { limit: String(pageSize), ...(cursor ? { since: cursor } : {}) })
    if (r.status !== 200) throw new Error(`pull ${entityType} -> ${r.status} ${JSON.stringify(r.data)}`)
    items.push(...r.data.items)
    cursor = r.data.nextCursor
    if (!r.data.hasMore) break
  }
  return { items, cursor }
}
const one = async (token, op) => (await push(token, op)).data?.results?.[0]
const op = (opType, entityType, entityId, payload, baseVersion = null) => ({
  opId: randomUUID(),
  opType,
  entityType,
  entityId,
  baseVersion,
  payload,
  clientTimestamp: new Date().toISOString(),
})

// -------------------------------------------------------------- seed -----
section('0. Seed (standard OM WMS API)')
const listItems = (r) => r.data?.items ?? r.data?.data ?? []

async function ensure(path, listQuery, matchFn, body) {
  const found = listItems(await call('GET', `${path}?${listQuery}`, { token: admin })).find(matchFn)
  if (found) return found.id
  const r = await call('POST', path, { token: admin, json: body })
  if (r.status >= 300) throw new Error(`seed POST ${path} -> ${r.status} ${JSON.stringify(r.data)}`)
  return r.data.id ?? r.data.result?.id
}

const whId = await ensure('/api/wms/warehouses', 'pageSize=100&search=MSYNC', (w) => w.code === 'MSYNC', {
  name: 'MobileSync test warehouse',
  code: 'MSYNC',
  isActive: true,
})
const loc = {}
for (const [code, type] of [['MSYNC-STG', 'staging'], ['MSYNC-A1', 'bin'], ['MSYNC-B1', 'bin']]) {
  loc[code] = await ensure('/api/wms/locations', `pageSize=100&warehouseId=${whId}`, (l) => l.code === code, {
    warehouseId: whId,
    code,
    type,
    isActive: true,
  })
}
console.log('  warehouse', whId, 'locations', loc)

const skus = (await pullAll(admin, 'wms.sku')).items.filter((s) => !s.deletedAt && s.isActive)
const variantId = skus[0]?.id
check('catalog has at least one active sku', !!variantId, skus.length)

// ----------------------------------------------------------- pull types --
section('1. Pull of every wms.* type')
const TYPES = [
  'wms.warehouse', 'wms.zone', 'wms.location', 'wms.sku', 'wms.lot', 'wms.balance',
  'wms.reservation', 'wms.asn', 'wms.receiving_line', 'wms.putaway_task', 'wms.movement', 'wms.stock_op',
]
for (const t of TYPES) {
  const r = await pull(admin, t, { limit: '5' })
  const okShape = r.status === 200 && Array.isArray(r.data.items) && typeof r.data.hasMore === 'boolean'
  check(`pull ${t}`, okShape, r.data)
  const first = r.data?.items?.[0]
  if (first) check(`${t} record has id/version/updatedAt/deletedAt`, first.id && first.version && first.updatedAt && 'deletedAt' in first, first)
}
const wmsWarehouses = (await pullAll(admin, 'wms.warehouse')).items
const myWh = wmsWarehouses.find((w) => w.id === whId)
check('warehouse MSYNC is pulled with wire fields', myWh?.code === 'MSYNC' && myWh.isActive === true && 'isPrimary' in myWh, myWh)
const sku0 = skus[0]
check('wms.sku carries sku/name/profile defaults', 'sku' in sku0 && 'name' in sku0 && typeof sku0.trackLot === 'boolean' && typeof sku0.reorderPoint === 'number', sku0)

section('2. Paging and cursor')
const locs1 = await pull(admin, 'wms.location', { limit: '1' })
check('limit=1 returns one location and hasMore', locs1.data.items.length === 1 && locs1.data.hasMore === true, locs1.data)
const seen = new Set()
let cursor
for (let i = 0; i < 500; i++) {
  const r = await pull(admin, 'wms.location', { limit: '1', ...(cursor ? { since: cursor } : {}) })
  for (const it of r.data.items) seen.add(it.id)
  cursor = r.data.nextCursor
  if (!r.data.hasMore) break
}
check('walking with limit=1 yields all 3 seeded locations (no duplicates)', [...Object.values(loc)].every((id) => seen.has(id)), [...seen])
const again = await pull(admin, 'wms.location', { since: cursor })
check('pull with the last cursor returns nothing new', again.data.items.length === 0 && again.data.hasMore === false, again.data)
const bad = await pull(admin, 'wms.location', { since: 'not-a-cursor' })
check('bad cursor -> 400 INVALID_CURSOR', bad.status === 400 && bad.data?.error?.code === 'INVALID_CURSOR', bad.data)
const unknown = await pull(admin, 'wms.nope')
check('unknown type -> 400 UNKNOWN_ENTITY_TYPE', unknown.status === 400 && unknown.data?.error?.code === 'UNKNOWN_ENTITY_TYPE', unknown.data)

// ------------------------------------------------------------ stock ops --
section('3. wms.stock_op: receive, replay, balance and movement visible via pull')
const base = { warehouseId: whId, catalogVariantId: variantId }
const recvId = randomUUID()
const recvOp = op('create', 'wms.stock_op', recvId, { kind: 'receive', ...base, locationId: loc['MSYNC-A1'], quantity: 50, reason: 'mobile_sync check seed' })
const r1 = await one(admin, recvOp)
check('receive applied', r1?.status === 'applied' && r1.record?.kind === 'receive' && r1.record.movementIds.length === 1, r1)
const r1b = await one(admin, recvOp)
check('same opId again -> replayed:true, same result', r1b?.status === 'applied' && r1b.replayed === true && r1b.record?.movementIds?.[0] === r1.record?.movementIds?.[0], r1b)
const r1c = await one(admin, { ...recvOp, payload: { ...recvOp.payload, quantity: 51 } })
check('same opId + other payload -> IDEMPOTENCY_KEY_MISMATCH', r1c?.status === 'rejected' && r1c.error?.code === 'IDEMPOTENCY_KEY_MISMATCH', r1c)
const r1d = await one(admin, { ...recvOp, opId: randomUUID() })
check('same entityId, new opId (client lost the result) -> conflict, not a second receipt', r1d?.status === 'conflict', r1d)

const bal = async (location) => {
  const all = (await pullAll(admin, 'wms.balance')).items
  return all.filter((b) => b.warehouseId === whId && b.locationId === loc[location] && b.catalogVariantId === variantId && !b.deletedAt)
}
const sum = (rows, key = 'quantityOnHand') => rows.reduce((a, b) => a + b[key], 0)
const a1Start = sum(await bal('MSYNC-A1'))
check('balance A1 has at least 50 on hand (wire numbers)', a1Start >= 50 && typeof (await bal('MSYNC-A1'))[0].quantityAvailable === 'number', a1Start)
const mv = (await pullAll(admin, 'wms.movement')).items
check('movement of the receipt is pulled (referenceId = client entityId)', mv.some((m) => m.referenceId === recvId && m.type === 'receipt' && m.quantity === 50), mv.slice(-2))

section('4. move / adjust / cycle_count')
const mvId = randomUUID()
const m1 = await one(admin, op('create', 'wms.stock_op', mvId, { kind: 'move', ...base, fromLocationId: loc['MSYNC-A1'], toLocationId: loc['MSYNC-B1'], quantity: 10, reason: 'check move' }))
check('move applied', m1?.status === 'applied' && m1.record.movementIds.length >= 1, m1)
const b1 = sum(await bal('MSYNC-B1'))
check('B1 holds 10 after the move, A1 lost 10', b1 >= 10 && sum(await bal('MSYNC-A1')) === a1Start - 10, { b1 })
const mBig = await one(admin, op('create', 'wms.stock_op', randomUUID(), { kind: 'move', ...base, fromLocationId: loc['MSYNC-A1'], toLocationId: loc['MSYNC-B1'], quantity: 100000, reason: 'too much' }))
check('move of more than available -> rejected BUSINESS_RULE (insufficient_stock)', mBig?.status === 'rejected' && mBig.error?.code === 'BUSINESS_RULE' && /insufficient_stock/.test(mBig.error.message), mBig)
const aj = await one(admin, op('create', 'wms.stock_op', randomUUID(), { kind: 'adjust', ...base, locationId: loc['MSYNC-A1'], delta: -5, reason: 'check adjust' }))
check('adjust -5 applied', aj?.status === 'applied', aj)
const aj0 = await one(admin, op('create', 'wms.stock_op', randomUUID(), { kind: 'adjust', ...base, locationId: loc['MSYNC-A1'], delta: 0, reason: 'zero' }))
check('adjust 0 -> rejected VALIDATION_ERROR', aj0?.status === 'rejected' && aj0.error?.code === 'VALIDATION_ERROR', aj0)
const a1Now = sum(await bal('MSYNC-A1'))
const cc0 = await one(admin, op('create', 'wms.stock_op', randomUUID(), { kind: 'cycle_count', ...base, locationId: loc['MSYNC-A1'], countedQuantity: a1Now, reason: 'count equal' }))
check('cycle_count without variance -> applied, no movements, variance 0', cc0?.status === 'applied' && cc0.record.movementIds.length === 0 && cc0.record.varianceQty === 0, cc0)
const cc1 = await one(admin, op('create', 'wms.stock_op', randomUUID(), { kind: 'cycle_count', ...base, locationId: loc['MSYNC-A1'], countedQuantity: a1Now + 3, reason: 'count +3' }))
check('cycle_count +3 -> applied, 1 movement, variance 3', cc1?.status === 'applied' && cc1.record.movementIds.length === 1 && cc1.record.varianceQty === 3, cc1)
const unk = await one(admin, op('create', 'wms.stock_op', randomUUID(), { kind: 'teleport', ...base }))
check('unknown kind -> rejected VALIDATION_ERROR', unk?.status === 'rejected' && unk.error?.code === 'VALIDATION_ERROR', unk)
const invalidLoc = await one(admin, op('create', 'wms.stock_op', randomUUID(), { kind: 'adjust', ...base, locationId: randomUUID(), delta: 1, reason: 'x' }))
check('unknown location -> rejected or conflict (not a 500)', ['rejected', 'conflict'].includes(invalidLoc?.status), invalidLoc)
const upd = await one(admin, op('update', 'wms.stock_op', recvId, { quantity: 1 }, r1.newVersion))
check('update of a stock_op -> rejected UNSUPPORTED_OP', upd?.status === 'rejected' && upd.error?.code === 'UNSUPPORTED_OP', upd)
const del = await one(admin, op('delete', 'wms.stock_op', recvId, {}, r1.newVersion))
check('delete of a stock_op -> rejected UNSUPPORTED_OP', del?.status === 'rejected' && del.error?.code === 'UNSUPPORTED_OP', del)
const roPush = await one(admin, op('update', 'wms.balance', randomUUID(), { quantityOnHand: 1 }, null))
check('push to a read-only type -> READ_ONLY_ENTITY', roPush?.status === 'rejected' && roPush.error?.code === 'READ_ONLY_ENTITY', roPush)

// -------------------------------------------------------------- putaway --
section('5. wms.putaway_task: start / stale / complete / cancel')
const taskCreate = await call('POST', '/api/wms/putaway-tasks/create-from-balance', {
  token: admin,
  json: { warehouseId: whId, sourceLocationId: loc['MSYNC-A1'], targetLocationId: loc['MSYNC-B1'], catalogVariantId: variantId, quantity: 4 },
})
const taskId = taskCreate.data?.taskId ?? taskCreate.data?.id ?? taskCreate.data?.result?.taskId
check('putaway task created via OM API', taskCreate.status < 300 && !!taskId, taskCreate)
let task = (await pullAll(admin, 'wms.putaway_task')).items.find((t) => t.id === taskId)
check('task pulled with status open', task?.status === 'open' && task.quantity === 4 && task.targetLocationId === loc['MSYNC-B1'], task)

const unkAct = await one(admin, op('update', 'wms.putaway_task', taskId, { action: 'dance' }, task.version))
check('unknown action -> rejected VALIDATION_ERROR', unkAct?.status === 'rejected' && unkAct.error?.code === 'VALIDATION_ERROR', unkAct)
const createT = await one(admin, op('create', 'wms.putaway_task', randomUUID(), { action: 'start' }))
check('create of a task from the phone -> UNSUPPORTED_OP', createT?.status === 'rejected' && createT.error?.code === 'UNSUPPORTED_OP', createT)

const startOp = op('update', 'wms.putaway_task', taskId, { action: 'start' }, task.version)
const s1 = await one(admin, startOp)
check('start applied, record in_progress, new version', s1?.status === 'applied' && s1.record?.status === 'in_progress' && s1.newVersion && s1.newVersion !== task.version, s1)
const s1b = await one(admin, startOp)
check('start replay -> replayed:true', s1b?.status === 'applied' && s1b.replayed === true, s1b)
const sStale = await one(admin, op('update', 'wms.putaway_task', taskId, { action: 'cancel' }, task.version))
check('stale baseVersion -> conflict with the current server record', sStale?.status === 'conflict' && sStale.serverRecord?.status === 'in_progress', sStale)

const c1 = await one(admin, op('update', 'wms.putaway_task', taskId, { action: 'complete', confirmedQuantity: 4, targetLocationId: loc['MSYNC-B1'] }, s1.newVersion))
check('complete applied, status done', c1?.status === 'applied' && c1.record?.status === 'done', c1)
const b1After = sum(await bal('MSYNC-B1'))
check('B1 stock grew by the putaway (4)', b1After >= b1 + 4, { b1, b1After })
const cCancel = await one(admin, op('update', 'wms.putaway_task', taskId, { action: 'cancel' }, c1.newVersion))
check('cancel of a done task -> conflict STATE_CONFLICT with server record', cCancel?.status === 'conflict' && cCancel.error?.code === 'STATE_CONFLICT' && cCancel.serverRecord?.status === 'done', cCancel)

// ------------------------------------------------------------------- asn --
section('6. wms.receiving_line / wms.asn: receive, idempotency, close')
const asnCreate = await call('POST', '/api/wms/asns', {
  token: admin,
  json: {
    warehouseId: whId,
    status: 'in_transit',
    expectedAt: new Date(Date.now() + 86400000).toISOString(),
    referenceNumber: 'MSYNC-' + randomUUID().slice(0, 8),
    lines: [{ catalogVariantId: variantId, expectedQty: 5, targetStagingLocationId: loc['MSYNC-STG'] }],
  },
})
const asnId = asnCreate.data?.id ?? asnCreate.data?.asnId ?? asnCreate.data?.result?.asnId
check('ASN created via OM API', asnCreate.status < 300 && !!asnId, asnCreate)
const asn0 = (await pullAll(admin, 'wms.asn')).items.find((a) => a.id === asnId)
const line0 = (await pullAll(admin, 'wms.receiving_line')).items.find((l) => l.asnId === asnId)
check('ASN and line pulled', asn0?.status === 'in_transit' && line0?.expectedQty === 5 && line0.qcStatus === 'pending', { asn0, line0 })

const recvLine = op('update', 'wms.receiving_line', line0.id, {
  action: 'receive', receivedQty: 3, targetReceivedQty: 3, qcStatus: 'passed', targetStagingLocationId: loc['MSYNC-STG'],
}, line0.version)
const stgBefore = sum(await bal('MSYNC-STG'))
const rl1 = await one(admin, recvLine)
check('receive 3 applied, receivedQty 3', rl1?.status === 'applied' && rl1.record?.receivedQty === 3, rl1)
const rl1b = await one(admin, recvLine)
check('receive replay (same opId) -> replayed', rl1b?.status === 'applied' && rl1b.replayed === true, rl1b)
const rl1c = await one(admin, op('update', 'wms.receiving_line', line0.id, {
  action: 'receive', receivedQty: 3, targetReceivedQty: 3, qcStatus: 'passed', targetStagingLocationId: loc['MSYNC-STG'],
}, rl1.newVersion))
check('same absolute target again (new opId) does not receive twice', rl1c?.status === 'applied' && rl1c.record?.receivedQty === 3, rl1c)
check('staging stock grew by 3 exactly once', sum(await bal('MSYNC-STG')) === stgBefore + 3, { stgBefore })
const rl2 = await one(admin, op('update', 'wms.receiving_line', line0.id, {
  action: 'receive', receivedQty: 2, targetReceivedQty: 5, qcStatus: 'passed', targetStagingLocationId: loc['MSYNC-STG'],
}, rl1c.newVersion))
check('receive remaining 2 -> receivedQty 5', rl2?.status === 'applied' && rl2.record?.receivedQty === 5, rl2)
const rlBad = await one(admin, op('update', 'wms.receiving_line', line0.id, { action: 'receive', receivedQty: 1, qcStatus: 'passed' }, rl2.newVersion))
check('receive without targetReceivedQty -> rejected VALIDATION_ERROR', rlBad?.status === 'rejected' && rlBad.error?.code === 'VALIDATION_ERROR', rlBad)
const asnNow = (await pullAll(admin, 'wms.asn')).items.find((a) => a.id === asnId)
check('ASN version moved on after receiving (why close skips the version check)', asnNow.version !== asn0.version, { a: asn0.version, b: asnNow.version })
const cl = await one(admin, op('update', 'wms.asn', asnId, { action: 'close' }, asn0.version))
check('close with a stale base still applies (idempotent command)', cl?.status === 'applied' && ['received', 'closed'].includes(cl.record?.status), cl)
const rlAfter = await one(admin, op('update', 'wms.receiving_line', line0.id, { action: 'receive', receivedQty: 1, targetReceivedQty: 6, qcStatus: 'passed', targetStagingLocationId: loc['MSYNC-STG'] }, rl2.newVersion))
console.log(`  (receive on closed ASN -> ${rlAfter?.status}/${rlAfter?.error?.code}: ${rlAfter?.error?.message})`)
check('receiving on a closed ASN is not applied', rlAfter && rlAfter.status !== 'applied', rlAfter)
const tasks = (await pullAll(admin, 'wms.putaway_task')).items.filter((t) => t.warehouseId === whId && t.status === 'open' && t.targetLocationId !== loc['MSYNC-B1'])
check('receiving created putaway tasks on the server (pulled later)', tasks.length >= 1, tasks.length)

// -------------------------------------------------------------- features --
section('7. Permissions')
if (employee) {
  const e1 = await pull(employee, 'wms.warehouse')
  const e2 = await one(employee, op('create', 'wms.stock_op', randomUUID(), { kind: 'adjust', ...base, locationId: loc['MSYNC-A1'], delta: 1, reason: 'employee' }))
  check('employee (wms.view only) can pull', e1.status === 200, e1.status)
  check('employee stock_op adjust -> rejected FORBIDDEN (no wms.adjust_inventory)', e2?.status === 'rejected' && e2.error?.code === 'FORBIDDEN', e2)
}

// ------------------------------------------------- operator / supervisor --
section('8. Putaway for real roles: supervisor assigns, operator starts and completes')
check('supervisor@acme.com and operator@acme.com can log in', !!supervisor && !!operator, { supervisor: !!supervisor, operator: !!operator })
if (supervisor && operator) {
  const operatorId = userIdOf(operator)
  const t2 = await call('POST', '/api/wms/putaway-tasks/create-from-balance', {
    token: admin,
    json: { warehouseId: whId, sourceLocationId: loc['MSYNC-A1'], targetLocationId: loc['MSYNC-B1'], catalogVariantId: variantId, quantity: 2 },
  })
  const t2Id = t2.data?.taskId ?? t2.data?.id ?? t2.data?.result?.taskId
  check('task created for the operator scenario', t2.status < 300 && !!t2Id, t2)
  const find = async (token, id) => (await pullAll(token, 'wms.putaway_task')).items.find((t) => t.id === id)
  let t = await find(operator, t2Id)
  check('operator pulls the task: open, unassigned, no result yet', t?.status === 'open' && t.assignedTo === null && t.resultMovementId === null && typeof t.createdAt === 'string', t)

  const selfAssign = await one(operator, op('update', 'wms.putaway_task', t2Id, { action: 'assign' }, t.version))
  check('operator cannot assign (to themselves) -> rejected FORBIDDEN', selfAssign?.status === 'rejected' && selfAssign.error?.code === 'FORBIDDEN', selfAssign)
  const startUnassigned = await one(operator, op('update', 'wms.putaway_task', t2Id, { action: 'start' }, t.version))
  check('operator cannot start a task that is not assigned to them -> rejected FORBIDDEN', startUnassigned?.status === 'rejected' && startUnassigned.error?.code === 'FORBIDDEN', startUnassigned)

  const asg = await one(supervisor, op('update', 'wms.putaway_task', t2Id, { action: 'assign', assignedTo: operatorId }, t.version))
  check('supervisor assigns the task to the operator', asg?.status === 'applied' && asg.record?.assignedTo === operatorId, asg)
  if (employee) {
    const empStart = await one(employee, op('update', 'wms.putaway_task', t2Id, { action: 'start' }, asg.newVersion))
    check('a user without wms.adjust_inventory cannot start -> rejected FORBIDDEN', empStart?.status === 'rejected' && empStart.error?.code === 'FORBIDDEN', empStart)
  }
  const st = await one(operator, op('update', 'wms.putaway_task', t2Id, { action: 'start' }, asg.newVersion))
  check('assigned operator starts the task (no wms.manage_putaway needed)', st?.status === 'applied' && st.record?.status === 'in_progress', st)
  const opCancel = await one(operator, op('update', 'wms.putaway_task', t2Id, { action: 'cancel' }, st.newVersion))
  check('operator cannot cancel -> rejected FORBIDDEN', opCancel?.status === 'rejected' && opCancel.error?.code === 'FORBIDDEN', opCancel)

  const b2Before = sum(await bal('MSYNC-B1'))
  const completeOp = op('update', 'wms.putaway_task', t2Id, { action: 'complete', confirmedQuantity: 2, targetLocationId: loc['MSYNC-B1'] }, st.newVersion)
  const done = await one(operator, completeOp)
  check('operator completes: done, target set, result movement + time present', done?.status === 'applied' && done.record?.status === 'done' && done.record.targetLocationId === loc['MSYNC-B1'] && !!done.record.resultMovementId && !!done.record.completedAt, done)
  const b2After = sum(await bal('MSYNC-B1'))
  check('target location stock grew by exactly the confirmed quantity', Math.abs(b2After - (b2Before + 2)) < 1e-6, { b2Before, b2After })
  const again = await one(operator, completeOp)
  check('same opId again -> replayed:true', again?.status === 'applied' && again.replayed === true, again)
  const again2 = await one(operator, op('update', 'wms.putaway_task', t2Id, { action: 'complete', confirmedQuantity: 2, targetLocationId: loc['MSYNC-B1'] }, done.newVersion))
  const b2Twice = sum(await bal('MSYNC-B1'))
  check('second confirmation with a new opId does not move stock again', Math.abs(b2Twice - b2After) < 1e-6 && (again2?.status === 'applied' || again2?.status === 'conflict'), { again2: again2?.status, b2After, b2Twice })
  const moves = (await pullAll(operator, 'wms.movement')).items.filter((m) => m.id === done.record.resultMovementId)
  check('result movement is pulled: type putaway, quantity 2, from A1 to B1', moves.length === 1 && moves[0].type === 'putaway' && moves[0].quantity === 2 && moves[0].locationToId === loc['MSYNC-B1'], moves)

  // The supervisor can cancel; the operator's own stock operations follow wms.adjust_inventory.
  const t3 = await call('POST', '/api/wms/putaway-tasks/create-from-balance', {
    token: admin,
    json: { warehouseId: whId, sourceLocationId: loc['MSYNC-A1'], targetLocationId: loc['MSYNC-B1'], catalogVariantId: variantId, quantity: 1 },
  })
  const t3Id = t3.data?.taskId ?? t3.data?.id ?? t3.data?.result?.taskId
  const t3p = await find(supervisor, t3Id)
  const supCancel = await one(supervisor, op('update', 'wms.putaway_task', t3Id, { action: 'cancel' }, t3p?.version))
  check('supervisor cancels a task', supCancel?.status === 'applied' && supCancel.record?.status === 'cancelled', supCancel)
  const opAdjust = await one(operator, op('create', 'wms.stock_op', randomUUID(), { kind: 'adjust', ...base, locationId: loc['MSYNC-A1'], delta: 1, reason: 'operator' }))
  check('operator stock_op adjust is applied (wms.adjust_inventory)', opAdjust?.status === 'applied', opAdjust)
}

const noAuth = await call('GET', '/api/mobile_sync/pull?entityType=wms.warehouse')
check('no token -> 401', noAuth.status === 401, noAuth.status)
const noAuthPush = await call('POST', '/api/mobile_sync/push', { json: { operations: [] } })
check('push without token -> 401', noAuthPush.status === 401, noAuthPush.status)

console.log(`\n=== ${passed} passed, ${failed} failed ===`)
if (failed) console.log('Failed:\n - ' + failures.join('\n - '))
process.exit(failed ? 1 : 0)
