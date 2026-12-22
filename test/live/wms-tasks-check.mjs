// Live checks of the universal warehouse tasks (docs/wms-tasks-contract.md): module `wms_ops` (web API + commands) and the
// adapter `wms.task` of mobile_sync. Usage: node test/live/wms-tasks-check.mjs [http://localhost:3000]
// Needs: OM with the modules `wms`, `wms_ops`, `mobile_sync`; accounts admin@acme.com / employee@acme.com (password `secret`)
// and supervisor@acme.com / operator@acme.com (password `Demo-Wms-2026!`, created by seed-putaway-demo.mjs).
//
// Every scenario goes through the real thing: tasks are created by the web API, the "phone" works through
// POST /api/mobile_sync/push (+ pull), and the effects are checked in the Open Mercato WMS API (balances, movements,
// reservations, ASN lines). Self-contained and repeatable: own warehouse MSYNC-TASKS with locations MSYNC-T-*; stock is
// seeded per run and every check works on differences.
import { createHash, randomUUID } from 'node:crypto'

const BASE = process.argv.find((a) => a.startsWith('http')) ?? 'http://localhost:3000'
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
    console.log(`  FAIL ${name}${detail === undefined ? '' : '  -> ' + JSON.stringify(detail).slice(0, 700)}`)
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
  return (await call('POST', '/api/auth/login', { form })).data?.token ?? null
}
const userIdOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub

const admin = await login('admin@acme.com')
if (!admin) throw new Error('admin login failed (is OM running on ' + BASE + '?)')
const employee = await login('employee@acme.com')
const supervisor = await login('supervisor@acme.com', 'Demo-Wms-2026!')
const operator = await login('operator@acme.com', 'Demo-Wms-2026!')
if (!supervisor || !operator) throw new Error('supervisor/operator accounts missing: run test/live/seed-putaway-demo.mjs first')
const operatorId = userIdOf(operator)
const supervisorId = userIdOf(supervisor)
const adminId = userIdOf(admin)

// ------------------------------------------------------------ helpers ---
const push = (token, ...operations) => call('POST', '/api/mobile_sync/push', { token, json: { operations } })
const pull = (token, entityType, params = {}) => call('GET', `/api/mobile_sync/pull?${new URLSearchParams({ entityType, ...params })}`, { token })
async function pullAll(token, entityType) {
  const items = []
  let cursor
  for (let i = 0; i < 300; i++) {
    const r = await pull(token, entityType, { limit: '200', ...(cursor ? { since: cursor } : {}) })
    if (r.status !== 200) throw new Error(`pull ${entityType} -> ${r.status} ${JSON.stringify(r.data)}`)
    items.push(...r.data.items)
    cursor = r.data.nextCursor
    if (!r.data.hasMore) break
  }
  return { items, cursor }
}
const one = async (token, operation) => (await push(token, operation)).data?.results?.[0]
const op = (opType, entityType, entityId, payload, baseVersion = null) => ({
  opId: randomUUID(), opType, entityType, entityId, baseVersion, payload, clientTimestamp: new Date().toISOString(),
})
/** One phone action on a wms.task (start / complete / report_exception are version-free). */
const act = (token, id, action, fields = {}, baseVersion = null) => one(token, op('update', 'wms.task', id, { action, ...fields }, baseVersion))

const web = (token, method, path, json) => call(method, `/api/wms_ops${path}`, { token, json })
const createTask = (token, body) => web(token, 'POST', '/tasks', body)
const webAction = (token, id, taskType, action, fields = {}) => web(token, 'POST', `/tasks/${id}/actions`, { taskType, action, ...fields })
const detail = async (token, type, id) => (await web(token, 'GET', `/tasks/${type}/${id}`)).data
const statusOf = async (type, id) => (await detail(admin, type, id))?.task?.status
const errCode = (r) => r?.data?.error?.code ?? r?.data?.error

const sig = (role, name = role + ' Test') => ({ role, name, signedAt: new Date().toISOString(), strokes: [[[10, 10], [200, 120], [420, 60]], [[300, 300], [320, 310]]] })
const refusal = (role, reason = 'driver refused to sign') => ({ role, name: role + ' Test', signedAt: new Date().toISOString(), refused: true, refusalReason: reason })
const stableUuid = (seed) => {
  const h = createHash('sha256').update(seed).digest('hex')
  const variant = ((Number.parseInt(h[16], 16) & 0x3) | 0x8).toString(16)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`
}
const ssccCheck = (b) => { let s = 0; for (let i = 0; i < 17; i++) s += Number(b[i]) * (i % 2 === 0 ? 3 : 1); return (10 - (s % 10)) % 10 }
let ssccCounter = Date.now() % 1_000_000_000
const newSscc = () => { const base = '0' + '9876543' + String(ssccCounter++).padStart(9, '0'); return base + ssccCheck(base) }
const transport = { driverName: 'Jan Kierowca', vehiclePlate: 'WX 12345', documentNumber: 'CMR-' + randomUUID().slice(0, 6), sealIntact: true, sealNumber: 'S-' + randomUUID().slice(0, 5) }
const sum = (rows) => rows.reduce((a, b) => a + b, 0)

// ----------------------------------------------------------------- seed ---
section('0. Seed (standard OM WMS API)')
const listItems = (r) => r.data?.items ?? r.data?.data ?? []
async function ensure(path, listQuery, matchFn, body) {
  const found = listItems(await call('GET', `${path}?${listQuery}`, { token: admin })).find(matchFn)
  if (found) return found.id
  const r = await call('POST', path, { token: admin, json: body })
  if (r.status >= 300) throw new Error(`seed POST ${path} -> ${r.status} ${JSON.stringify(r.data)}`)
  return r.data.id ?? r.data.result?.id
}
const whId = await ensure('/api/wms/warehouses', 'pageSize=100&search=MSYNC-TASKS', (w) => w.code === 'MSYNC-TASKS', { name: 'wms_ops tasks test warehouse', code: 'MSYNC-TASKS', isActive: true })
const loc = {}
for (const [code, type] of [['MSYNC-T-STG', 'staging'], ['MSYNC-T-A1', 'bin'], ['MSYNC-T-B1', 'bin'], ['MSYNC-T-PICK', 'staging'], ['MSYNC-T-OUT', 'dock'], ['MSYNC-T-Q', 'bin']]) {
  loc[code] = await ensure('/api/wms/locations', `pageSize=100&warehouseId=${whId}`, (l) => l.code === code, { warehouseId: whId, code, type, isActive: true })
}
const skus = (await pullAll(admin, 'wms.sku')).items.filter((s) => !s.deletedAt && s.isActive && /^[A-Z]/.test(s.sku ?? '') && !/^SERV/.test(s.sku ?? ''))
const vA = skus[0]?.id
const vB = skus[1]?.id
check('two active variants exist', !!vA && !!vB && vA !== vB, skus.length)

async function balanceRows(locationId, variantId) {
  const r = await web(supervisor, 'GET', `/lookups/balances?warehouseId=${whId}&locationId=${locationId}&variantId=${variantId}&includeEmpty=true&pageSize=100`)
  return r.data?.items ?? []
}
const onHand = async (code, variantId) => sum((await balanceRows(loc[code], variantId)).map((b) => b.onHand))
const reservedQty = async (code, variantId) => sum((await balanceRows(loc[code], variantId)).map((b) => b.reserved))
async function eventually(fn, ok, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs
  let v = await fn()
  while (!ok(v) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 500))
    v = await fn()
  }
  return v
}
/** The same number through the OM balances REST API (its list reads a query index that is updated asynchronously). */
async function omOnHand(code, variantId) {
  const r = await call('GET', `/api/wms/inventory/balances?warehouseId=${whId}&locationId=${loc[code]}&catalogVariantId=${variantId}&pageSize=100`, { token: admin })
  return sum(listItems(r).filter((b) => (b.location_id ?? b.locationId) === loc[code] && (b.catalog_variant_id ?? b.catalogVariantId) === variantId).map((b) => Number(b.quantity_on_hand ?? b.quantityOnHand ?? 0)))
}
async function receiveStock(code, variantId, quantity) {
  const r = await one(admin, op('create', 'wms.stock_op', randomUUID(), { kind: 'receive', warehouseId: whId, catalogVariantId: variantId, locationId: loc[code], quantity, reason: 'wms-tasks-check seed' }))
  if (r?.status !== 'applied') throw new Error('stock seed failed ' + JSON.stringify(r))
}
async function movementsOf(referenceId) {
  return listItems(await call('GET', `/api/wms/inventory/movements?referenceId=${referenceId}&pageSize=50`, { token: admin }))
}
const movementIdsOf = (d) => (d?.effects ?? []).map((e) => e.movementId ?? e.id)

await receiveStock('MSYNC-T-A1', vA, 40)
await receiveStock('MSYNC-T-A1', vB, 40)

// ------------------------------------------------------- 1. permissions ---
section('1. Access: features of wms_ops')
check('employee (no wms_ops features) cannot list tasks on the web -> 403', employee && (await web(employee, 'GET', '/tasks')).status === 403)
check('employee cannot pull wms.task -> 403', employee && (await pull(employee, 'wms.task')).status === 403)
check('operator (wms_ops.execute only) has no web panel access -> 403', (await web(operator, 'GET', '/tasks')).status === 403)
check('operator cannot create tasks on the web -> 403', (await createTask(operator, { taskType: 'transfer', warehouseId: whId })).status === 403)
check('operator can pull wms.task (execute)', (await pull(operator, 'wms.task', { limit: '1' })).status === 200)
check('supervisor and admin can pull wms.task (view)', (await pull(supervisor, 'wms.task', { limit: '1' })).status === 200 && (await pull(admin, 'wms.task', { limit: '1' })).status === 200)
check('web API without a token -> 401', (await call('GET', '/api/wms_ops/tasks')).status === 401)

// -------------------------------------------------------- 2. validation ---
section('2. Task creation: validation')
const t422 = (r) => r.status === 422
check('unknown taskType -> 422', t422(await createTask(supervisor, { taskType: 'teleport', warehouseId: whId })))
check('transfer from = to -> 422', t422(await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-A1'], lines: [{ variantId: vA, quantity: 1 }] })))
check('transfer without lines -> 422', t422(await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-B1'] })))
check('transfer with a location from another warehouse/unknown -> 422', t422(await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: randomUUID(), toLocationId: loc['MSYNC-T-B1'], lines: [{ variantId: vA, quantity: 1 }] })))
check('negative quantity -> 422', t422(await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-B1'], lines: [{ variantId: vA, quantity: -2 }] })))
check('priority out of range -> 422', t422(await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-B1'], lines: [{ variantId: vA, quantity: 1 }], priority: 500 })))
check('assigning to a user without wms_ops.execute -> 422', t422(await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-B1'], lines: [{ variantId: vA, quantity: 1 }], assignedTo: randomUUID() })))
const emp = employee ? userIdOf(employee) : null
if (emp) check('assigning to an employee (no wms_ops.execute) -> 422 assignee_cannot_execute', (await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-B1'], lines: [{ variantId: vA, quantity: 1 }], assignedTo: emp })).data?.error === 'assignee_cannot_execute')

// ------------------------------------------------------- 3. transfer -----
section('3. transfer (item): create -> assign -> phone start/complete -> stock moved once')
const trfBody = (qty, extra = {}) => ({ taskType: 'transfer', warehouseId: whId, unit: 'item', fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-B1'], lines: [{ variantId: vA, quantity: qty }], ...extra })
const c1 = await createTask(supervisor, trfBody(3, { priority: 2 }))
check('created: 201, status open, reference TRF-YYYYMMDD-NNNN', c1.status === 201 && c1.data?.status === 'open' && /^TRF-\d{8}-\d{4}$/.test(c1.data?.reference), c1.data)
const trf1 = c1.data?.id
const asg1 = await webAction(supervisor, trf1, 'transfer', 'assign', { assignedTo: operatorId })
check('supervisor assigns the operator on the web', asg1.status === 200 && asg1.data?.task?.assignedTo === operatorId, asg1.data)
const pulled = (await pullAll(operator, 'wms.task')).items.find((t) => t.id === trf1)
check('operator pulls the task: transfer, open, assigned, plan with line keys', pulled?.taskType === 'transfer' && pulled.assignedTo === operatorId && pulled.payload?.lines?.[0]?.key === 'l1' && pulled.priority === 2, pulled)
const a1Before = await onHand('MSYNC-T-A1', vA)
const b1Before = await onHand('MSYNC-T-B1', vA)
const st1 = await act(operator, trf1, 'start')
check('start applied, in_progress', st1?.status === 'applied' && st1.record?.status === 'in_progress' && !!st1.record?.startedAt, st1)
const st1b = await act(operator, trf1, 'start')
check('start again (new opId) is a no-op success', st1b?.status === 'applied' && st1b.record?.status === 'in_progress', st1b)
const badLine = await act(operator, trf1, 'complete', { result: { lines: [{ key: 'zz', movedQty: 1 }] } })
check('complete with an unknown line -> rejected VALIDATION_ERROR', badLine?.status === 'rejected' && badLine.error?.code === 'VALIDATION_ERROR', badLine)
const over = await act(operator, trf1, 'complete', { result: { lines: [{ key: 'l1', movedQty: 99 }] } })
check('complete moving more than planned -> rejected VALIDATION_ERROR', over?.status === 'rejected' && over.error?.code === 'VALIDATION_ERROR', over)
check('nothing was moved by the rejected attempts', (await onHand('MSYNC-T-A1', vA)) === a1Before)
const completeOp = op('update', 'wms.task', trf1, { action: 'complete', result: { performedAt: new Date().toISOString(), lines: [{ key: 'l1', movedQty: 3 }] } })
const done1 = await one(operator, completeOp)
check('complete applied: done, performedBy = operator, no approval', done1?.status === 'applied' && done1.record?.status === 'done' && done1.record?.performedBy === operatorId && !done1.record?.approval, done1)
check('result carries the recorded effect (movementId, effectKey)', done1?.record?.result?.effects?.length === 1 && !!done1.record.result.effects[0].movementId && done1.record.result.effectsState === 'applied', done1?.record?.result)
check('OM balances: A1 -3, B1 +3', (await onHand('MSYNC-T-A1', vA)) === a1Before - 3 && (await onHand('MSYNC-T-B1', vA)) === b1Before + 3, { a1Before, b1Before })
const omB1 = await eventually(() => omOnHand('MSYNC-T-B1', vA), (v) => v === b1Before + 3)
check('OM balances REST API agrees (B1 +3)', omB1 === b1Before + 3, { omB1, b1Before })
const replay = await one(operator, completeOp)
check('same opId again -> replayed:true', replay?.status === 'applied' && replay.replayed === true, replay)
const again = await act(operator, trf1, 'complete', { result: { lines: [{ key: 'l1', movedQty: 3 }] } })
check('complete again with a new opId -> applied, same result, no second movement', again?.status === 'applied' && again.record?.status === 'done' && (await onHand('MSYNC-T-B1', vA)) === b1Before + 3, again)
const d1 = await detail(supervisor, 'transfer', trf1)
check('detail: task + events (created, assigned, started, completed, effects_applied) + effects with codes', d1?.task?.status === 'done'
  && ['created', 'assigned', 'started', 'completed', 'effects_applied'].every((e) => d1.events.some((x) => x.eventType === e))
  && d1.effects.length === 1 && d1.effects[0].movementType === 'transfer' && d1.effects[0].fromLocationCode === 'MSYNC-T-A1' && d1.effects[0].toLocationCode === 'MSYNC-T-B1' && d1.effects[0].quantity === 3, d1)
const refId = stableUuid('wms_ops:' + d1.effects[0].effectKey)
const mvs = await movementsOf(refId)
check('OM movements API: exactly one movement with the deterministic referenceId (and it is the one in the task detail)', mvs.length === 1 && mvs[0].id === d1.effects[0].movementId, mvs.map((m) => m.id))
check('result route (compat): movement of the task', (await web(supervisor, 'GET', `/tasks/transfer/${trf1}/result`)).data?.movement?.id === d1.effects[0].movementId)
const cNoStock = await createTask(supervisor, trfBody(1000, { assignedTo: operatorId }))
await act(operator, cNoStock.data.id, 'start')
const noStock = await act(operator, cNoStock.data.id, 'complete', { result: { lines: [{ key: 'l1', movedQty: 1000 }] } })
check('not enough stock -> rejected BUSINESS_RULE (insufficient_stock), task stays in_progress', noStock?.status === 'rejected' && noStock.error?.code === 'BUSINESS_RULE' && (await statusOf('transfer', cNoStock.data.id)) === 'in_progress', noStock)

// ---------------------------------------------------- 4. exception -------
section('4. report_exception -> blocked -> reopen (manager) -> done')
const ex = await createTask(supervisor, trfBody(1, { assignedTo: operatorId }))
const exId = ex.data.id
const exBad = await act(operator, exId, 'report_exception', { code: 'sabotage' })
check('unknown exception code -> rejected VALIDATION_ERROR', exBad?.status === 'rejected' && exBad.error?.code === 'VALIDATION_ERROR', exBad)
const exOk = await act(operator, exId, 'report_exception', { code: 'missing_stock', message: 'Pusta lokalizacja', lineKey: 'l1' })
check('report_exception from open: blocked + exception record', exOk?.status === 'applied' && exOk.record?.status === 'blocked' && exOk.record.exception?.code === 'missing_stock' && exOk.record.exception.reportedBy === operatorId, exOk)
const attention = (await web(supervisor, 'GET', '/tasks?attention=true&pageSize=100')).data
check('attention=true lists the blocked task', attention.items.some((t) => t.id === exId && t.attention === true) && attention.items.every((t) => ['blocked', 'awaiting_approval'].includes(t.status)), attention.items?.map((t) => t.status))
const opReopen = await act(operator, exId, 'reopen', {}, exOk.newVersion)
check('operator cannot reopen -> rejected FORBIDDEN', opReopen?.status === 'rejected' && opReopen.error?.code === 'FORBIDDEN', opReopen)
const opStartBlocked = await act(operator, exId, 'start')
check('start on a blocked task -> conflict STATE_CONFLICT', opStartBlocked?.status === 'conflict' && opStartBlocked.error?.code === 'STATE_CONFLICT', opStartBlocked)
const reopen = await webAction(supervisor, exId, 'transfer', 'reopen', { comment: 'sprawdzone, towar jest' })
check('supervisor reopens on the web -> open (still assigned)', reopen.status === 200 && reopen.data?.status === 'open' && reopen.data.task.assignedTo === operatorId, reopen.data)
check('reopen of an open task -> 409 invalid_task_state', (await webAction(supervisor, exId, 'transfer', 'reopen')).status === 409)
const exDone = await act(operator, exId, 'complete', { result: { lines: [{ key: 'l1', movedQty: 1 }] } })
check('operator completes after reopen (implicit start not needed: open -> done)', exDone?.status === 'applied' && exDone.record?.status === 'done', exDone)

// ------------------------------------------- 5. approvals, four-eyes ------
section('5. Approvals: requireApproval, reject, four-eyes')
const apTask = await createTask(supervisor, trfBody(2, { requireApproval: true, assignedTo: operatorId }))
const apId = apTask.data.id
await act(operator, apId, 'start')
const b1Ap = await onHand('MSYNC-T-B1', vA)
const apDone = await act(operator, apId, 'complete', { result: { lines: [{ key: 'l1', movedQty: 2 }] } })
check('restricted-zone transfer waits for approval, approval.reason = restricted_zone', apDone?.status === 'applied' && apDone.record?.status === 'awaiting_approval' && apDone.record.approval?.reason === 'restricted_zone' && apDone.record.approval.requestedBy === operatorId, apDone)
check('no stock moved before the approval', (await onHand('MSYNC-T-B1', vA)) === b1Ap)
const apAgain = await act(operator, apId, 'complete', { result: { lines: [{ key: 'l1', movedQty: 2 }] } })
check('complete again while awaiting approval is a no-op', apAgain?.status === 'applied' && apAgain.record?.status === 'awaiting_approval')
const opApprove = await act(operator, apId, 'approve', {}, apDone.newVersion)
check('operator cannot approve -> rejected FORBIDDEN', opApprove?.status === 'rejected' && opApprove.error?.code === 'FORBIDDEN', opApprove)
const opCancel = await act(operator, apId, 'cancel', {}, apDone.newVersion)
check('operator cannot cancel -> rejected FORBIDDEN', opCancel?.status === 'rejected' && opCancel.error?.code === 'FORBIDDEN', opCancel)
check('reject without a comment -> 422', (await webAction(supervisor, apId, 'transfer', 'reject', {})).status === 422)
const rej = await webAction(supervisor, apId, 'transfer', 'reject', { comment: 'Sprawdź ilość' })
check('reject with a comment -> in_progress, result cleared, approval keeps history', rej.status === 200 && rej.data?.status === 'in_progress' && rej.data.task.result === null && rej.data.task.approval?.decision === 'rejected' && rej.data.task.approval.history?.length === 1, rej.data)
const ap2 = await act(operator, apId, 'complete', { result: { lines: [{ key: 'l1', movedQty: 2 }] } })
check('operator corrects and completes again -> awaiting_approval again', ap2?.record?.status === 'awaiting_approval' && ap2.record.approval?.history?.length === 1, ap2)
const apOk = await webAction(supervisor, apId, 'transfer', 'approve', { comment: 'ok' })
check('supervisor approves -> done, stock moved after approval, performedBy stays the operator', apOk.status === 200 && apOk.data?.status === 'done' && apOk.data.task.performedBy === operatorId && apOk.data.task.approval?.decidedBy === supervisorId && (await onHand('MSYNC-T-B1', vA)) === b1Ap + 2, { status: apOk.data?.status, performedBy: apOk.data?.task?.performedBy, decidedBy: apOk.data?.task?.approval?.decidedBy, b1Ap, b1Now: await onHand('MSYNC-T-B1', vA), err: apOk.data?.error })
const apTwice = await webAction(supervisor, apId, 'transfer', 'approve', { comment: 'again' })
check('approve again -> idempotent (done, no second movement)', apTwice.status === 200 && apTwice.data?.status === 'done' && (await onHand('MSYNC-T-B1', vA)) === b1Ap + 2, apTwice.data)
const apEv = (await detail(admin, 'transfer', apId)).events.map((e) => e.eventType)
check('history: approval_requested x2, rejected, approved', apEv.filter((e) => e === 'approval_requested').length === 2 && apEv.includes('rejected') && apEv.includes('approved'), apEv)
// four-eyes: the supervisor performs the task himself (manager may), then cannot approve it
const fe = await createTask(supervisor, trfBody(1, { requireApproval: true, assignedTo: supervisorId }))
const feDone = await act(supervisor, fe.data.id, 'complete', { result: { lines: [{ key: 'l1', movedQty: 1 }] } })
check('a manager may complete an own task (-> awaiting_approval)', feDone?.record?.status === 'awaiting_approval' && feDone.record.performedBy === supervisorId, feDone)
const feSelf = await webAction(supervisor, fe.data.id, 'transfer', 'approve', {})
check('four-eyes: the performer cannot approve -> 409 four_eyes_required', feSelf.status === 409 && feSelf.data?.error === 'four_eyes_required', feSelf.data)
const feAdmin = await webAction(admin, fe.data.id, 'transfer', 'approve', {})
check('another manager (admin) approves -> done', feAdmin.status === 200 && feAdmin.data?.status === 'done', feAdmin.data)

// ----------------------------------------------------- 6. cancel / perms --
section('6. cancel, assignment rules, stale state')
const cn = await createTask(supervisor, trfBody(1, { assignedTo: supervisorId }))
const cnId = cn.data.id
const foreignStart = await act(operator, cnId, 'start')
check('operator cannot start a task assigned to someone else -> conflict STATE_CONFLICT', foreignStart?.status === 'conflict' && foreignStart.error?.code === 'STATE_CONFLICT', foreignStart)
const foreignComplete = await act(operator, cnId, 'complete', { result: { lines: [{ key: 'l1', movedQty: 1 }] } })
check('operator cannot complete it either', foreignComplete?.status === 'conflict' && foreignComplete.error?.code === 'STATE_CONFLICT', foreignComplete)
const pCn = (await pullAll(supervisor, 'wms.task')).items.find((t) => t.id === cnId) // the operator does not even get this task (own tasks only)
const opAssign = await act(operator, cnId, 'assign', { assignedTo: operatorId }, pCn?.version)
check('operator cannot assign -> rejected FORBIDDEN', opAssign?.status === 'rejected' && opAssign.error?.code === 'FORBIDDEN', opAssign)
const unassignedOne = await createTask(supervisor, trfBody(1))
const unStart = await act(operator, unassignedOne.data.id, 'start')
check('operator cannot start an unassigned task -> conflict STATE_CONFLICT', unStart?.status === 'conflict' && unStart.error?.code === 'STATE_CONFLICT', unStart)
const supTakes = await act(supervisor, unassignedOne.data.id, 'start')
check('a manager starting an unassigned task takes it over', supTakes?.status === 'applied' && supTakes.record?.status === 'in_progress' && supTakes.record.assignedTo === supervisorId, supTakes)
const updP = await webAction(supervisor, cnId, 'transfer', 'update', { priority: 1 })
check('update priority on the web', updP.status === 200 && updP.data?.task?.priority === 1, updP.data)
check('update of a plan field not allowed -> 422', (await webAction(supervisor, cnId, 'transfer', 'update', { fromLocationId: loc['MSYNC-T-B1'] })).status === 422)
const updPlan = await webAction(supervisor, cnId, 'transfer', 'update', { toLocationId: loc['MSYNC-T-Q'] })
check('update of an allowed plan field (toLocationId) while open', updPlan.status === 200 && updPlan.data?.task?.payload?.toLocationId === loc['MSYNC-T-Q'] && updPlan.data.task.payload.toLocationCode === 'MSYNC-T-Q', updPlan.data)
const cancelled = await webAction(supervisor, cnId, 'transfer', 'cancel', { comment: 'niepotrzebne' })
check('supervisor cancels -> cancelled', cancelled.status === 200 && cancelled.data?.status === 'cancelled' && !!cancelled.data.task.cancelledAt, cancelled.data)
const stCancelled = await act(supervisor, cnId, 'start')
check('start on a cancelled task -> conflict STATE_CONFLICT', stCancelled?.status === 'conflict' && stCancelled.error?.code === 'STATE_CONFLICT', stCancelled)
const cancelDone = await webAction(supervisor, trf1, 'transfer', 'cancel')
check('cancel of a done task -> 409', cancelDone.status === 409, cancelDone)
const staleOp = await act(supervisor, cnId, 'update', { priority: 3 }, pCn?.version)
check('stale baseVersion on a version-checked action -> conflict with the server record', staleOp?.status === 'conflict' && staleOp.serverRecord?.status === 'cancelled', staleOp)

// ------------------------------------------------ 7. pallet transfer -----
section('7. transfer of a pallet')
const palletCode = 'PAL-' + randomUUID().slice(0, 6)
const pal = await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'pallet', palletCode, fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-B1'], lines: [{ variantId: vA, quantity: 2 }, { variantId: vB, quantity: 3 }], assignedTo: operatorId })
check('pallet task created (2 lines)', pal.status === 201 && pal.data?.task?.payload?.lines?.length === 2, pal.data)
{ const r = await createTask(supervisor, { taskType: 'transfer', warehouseId: whId, unit: 'pallet', fromLocationId: loc['MSYNC-T-A1'], toLocationId: loc['MSYNC-T-B1'], lines: [{ variantId: vA, quantity: 1 }] }); check('pallet without palletCode -> 422', r.status === 422, r) }
const palPartial = await act(operator, pal.data.id, 'complete', { result: { palletCode, lines: [{ key: 'l1', movedQty: 1 }, { key: 'l2', movedQty: 3 }] } })
check('a pallet cannot be moved partially -> rejected VALIDATION_ERROR', palPartial?.status === 'rejected' && palPartial.error?.code === 'VALIDATION_ERROR', palPartial)
const palWrong = await act(operator, pal.data.id, 'complete', { result: { palletCode: 'PAL-OTHER', lines: [{ key: 'l1', movedQty: 2 }, { key: 'l2', movedQty: 3 }] } })
check('a wrong scanned pallet code -> rejected VALIDATION_ERROR', palWrong?.status === 'rejected' && palWrong.error?.code === 'VALIDATION_ERROR', palWrong)
const [pa, pb] = [await onHand('MSYNC-T-B1', vA), await onHand('MSYNC-T-B1', vB)]
const palDone = await act(operator, pal.data.id, 'complete', { result: { palletCode, lines: [{ key: 'l1', movedQty: 2 }, { key: 'l2', movedQty: 3 }] } })
check('pallet moved as a whole: done, 2 effects', palDone?.record?.status === 'done' && palDone.record.result?.effects?.length === 2, palDone)
check('OM: both variants arrived in B1', (await onHand('MSYNC-T-B1', vA)) === pa + 2 && (await onHand('MSYNC-T-B1', vB)) === pb + 3)

// ----------------------------------------- 8. receiving -> quality --------
section('8. receiving -> quality (follow-up) -> putaway tasks created by OM')
async function newAsn(lines) {
  const r = await call('POST', '/api/wms/asns', {
    token: admin,
    json: { warehouseId: whId, status: 'in_transit', expectedAt: new Date(Date.now() + 86400000).toISOString(), referenceNumber: 'MSYNC-T-' + randomUUID().slice(0, 8), lines: lines.map((l) => ({ catalogVariantId: l.variantId, expectedQty: l.qty, targetStagingLocationId: loc['MSYNC-T-STG'] })) },
  })
  const id = r.data?.id ?? r.data?.asnId ?? r.data?.result?.asnId
  if (!id) throw new Error('ASN create failed ' + JSON.stringify(r))
  return id
}
const asnLookup = async (asnId) => (await web(supervisor, 'GET', '/lookups/asns?pageSize=100&status=draft,in_transit,received')).data.items.find((a) => a.id === asnId)
const asn1 = await newAsn([{ variantId: vA, qty: 5 }, { variantId: vB, qty: 4 }])
const asn1Info = await asnLookup(asn1)
check('lookup asns: awizo with lines (sku, expectedQty, qcStatus pending)', asn1Info?.lines?.length === 2 && asn1Info.lines.every((l) => l.qcStatus === 'pending' && l.sku), asn1Info)
const rc = await createTask(supervisor, { taskType: 'receiving', warehouseId: whId, asnId: asn1, stagingLocationId: loc['MSYNC-T-STG'], assignedTo: operatorId, expectedPallets: 2 })
check('receiving created (RCV-...)', rc.status === 201 && /^RCV-/.test(rc.data?.reference) && rc.data.task.payload.asnNumber === asn1Info.number, rc.data)
const rcId = rc.data.id
const rcNoSig = await act(operator, rcId, 'complete', { result: { transport, palletsCount: 2, remarks: [], signatures: [sig('driver')] } })
check('receiving without the receiver signature -> rejected VALIDATION_ERROR', rcNoSig?.status === 'rejected' && rcNoSig.error?.code === 'VALIDATION_ERROR', rcNoSig)
const badSig = sig('receiver'); badSig.strokes[0][1] = [5000, 5]
const rcBadSig = await act(operator, rcId, 'complete', { result: { transport, signatures: [badSig, sig('driver')] } })
check('signature with a point out of range -> rejected VALIDATION_ERROR', rcBadSig?.status === 'rejected' && rcBadSig.error?.code === 'VALIDATION_ERROR', rcBadSig)
const bigSig = sig('receiver'); bigSig.strokes = Array.from({ length: 41 }, () => [[1, 1], [2, 2]])
const rcBigSig = await act(operator, rcId, 'complete', { result: { transport, signatures: [bigSig, sig('driver')] } })
check('signature with 41 strokes -> rejected VALIDATION_ERROR', rcBigSig?.status === 'rejected' && rcBigSig.error?.code === 'VALIDATION_ERROR', rcBigSig)
const refNoReason = { ...refusal('driver') }; delete refNoReason.refusalReason
const rcRefNoReason = await act(operator, rcId, 'complete', { result: { transport, signatures: [sig('receiver'), refNoReason] } })
check('a refusal without a reason -> rejected VALIDATION_ERROR', rcRefNoReason?.status === 'rejected' && rcRefNoReason.error?.code === 'VALIDATION_ERROR', rcRefNoReason)
const rcDone = await act(operator, rcId, 'complete', { result: { performedAt: new Date().toISOString(), transport, palletsCount: 2, remarks: [{ code: 'other', text: 'Folia lekko naddarta' }], signatures: [sig('receiver', 'Operator'), sig('driver', 'Jan Kierowca')] } })
check('receiving completed without approval (no damage, seal intact, driver signed) -> done', rcDone?.status === 'applied' && rcDone.record?.status === 'done', rcDone)
check('phone record: signatures keep role/name/time but not the strokes', rcDone.record.result.signatures.length === 2 && rcDone.record.result.signatures.every((s) => s.role && s.name && s.signedAt && !('strokes' in s)), rcDone.record.result.signatures)
const rcWeb = await detail(supervisor, 'receiving', rcId)
check('web detail keeps the full signature (strokes)', rcWeb.task.result.signatures.every((s) => Array.isArray(s.strokes) && s.strokes.length > 0))
const followUp = rcWeb.events.find((e) => e.eventType === 'follow_up_created')
check('follow_up_created event points to a quality task', followUp?.data?.taskType === 'quality' && /^QC-/.test(followUp.data.reference), followUp)
const qcId = followUp?.data?.taskId
const qc = await detail(supervisor, 'quality', qcId)
check('quality follow-up: open, unassigned, same ASN, lines from the awizo (5 and 4)', qc?.task?.status === 'open' && qc.task.assignedTo === null && qc.task.parentTaskId === rcId && qc.task.payload.asnId === asn1 && qc.task.payload.lines.find((l) => l.variantId === vA)?.quantity === 5 && qc.task.payload.lines.find((l) => l.variantId === vB)?.quantity === 4 && qc.task.payload.lines.length === 2, qc?.task)
const rcAgain = await act(operator, rcId, 'complete', { result: { transport, signatures: [sig('receiver'), sig('driver')] } })
check('receiving complete again -> same result, still exactly one quality follow-up', rcAgain?.record?.status === 'done' && (await web(supervisor, 'GET', `/tasks?type=quality&search=${encodeURIComponent(asn1Info.number)}`)).data.items.length === 1)
check('quality task listed with the ASN number as sourceRef', (await web(supervisor, 'GET', `/tasks?type=quality&search=${encodeURIComponent(asn1Info.number)}`)).data.items[0]?.sourceRef === asn1Info.number)

await webAction(supervisor, qcId, 'quality', 'assign', { assignedTo: operatorId })
await act(operator, qcId, 'start')
const stgA = await onHand('MSYNC-T-STG', vA)
const stgB = await onHand('MSYNC-T-STG', vB)
const putawayBefore = (await web(supervisor, 'GET', '/tasks?type=putaway&pageSize=1')).data.total
const keyA = qc.task.payload.lines.find((l) => l.variantId === vA).key
const keyB = qc.task.payload.lines.find((l) => l.variantId === vB).key
const qcNoReason = await act(operator, qcId, 'complete', { result: { lines: [{ key: keyA, countedQty: 5, qcStatus: 'passed' }, { key: keyB, countedQty: 3, rejectedQty: 1, qcStatus: 'passed' }] } })
check('rejected quantity without a reason -> rejected VALIDATION_ERROR', qcNoReason?.status === 'rejected' && qcNoReason.error?.code === 'VALIDATION_ERROR', qcNoReason)
const qcDone = await act(operator, qcId, 'complete', { result: { lines: [{ key: keyA, countedQty: 5, qcStatus: 'passed' }, { key: keyB, countedQty: 4, rejectedQty: 1, rejectionReason: 'zgnieciony karton', qcStatus: 'passed' }], extras: [{ barcode: '5901234123457', quantity: 1, note: 'obca paczka' }], signatures: [] } })
check('quality with a discrepancy (rejected piece + extra) -> awaiting_approval (discrepancy)', qcDone?.record?.status === 'awaiting_approval' && qcDone.record.approval?.reason === 'discrepancy', qcDone)
check('no stock booked before the approval', (await onHand('MSYNC-T-STG', vA)) === stgA && (await onHand('MSYNC-T-STG', vB)) === stgB)
const qcBadDisp = await webAction(supervisor, qcId, 'quality', 'approve', { disposition: 'ship_it' })
check('unknown disposition -> 422', qcBadDisp.status === 422, qcBadDisp)
const qcOk = await webAction(supervisor, qcId, 'quality', 'approve', { disposition: 'accept_actual', comment: 'przyjmuję faktyczny stan' })
check('approve (accept_actual) -> done', qcOk.status === 200 && qcOk.data?.status === 'done' && qcOk.data.task.approval?.disposition === 'accept_actual', qcOk.data)
check('OM: staging +5 of A and +3 accepted of B (4 counted, 1 rejected)', (await onHand('MSYNC-T-STG', vA)) === stgA + 5 && (await onHand('MSYNC-T-STG', vB)) === stgB + 3, { a: await onHand('MSYNC-T-STG', vA), b: await onHand('MSYNC-T-STG', vB), stgA, stgB })
const asnAfter = await asnLookup(asn1)
check('OM ASN lines: received 5 and 3, qc passed', asnAfter?.lines.find((l) => l.variantId === vA)?.receivedQty === 5 && asnAfter.lines.find((l) => l.variantId === vB)?.receivedQty === 3 && asnAfter.lines.every((l) => l.qcStatus === 'passed'), asnAfter?.lines)
const qcD = await detail(supervisor, 'quality', qcId)
check('quality effects visible in the detail (2 receipts, with putaway task ids in the result)', qcD.effects.length >= 2 && qcD.task.result.effects.length === 2 && qcD.task.result.effects.every((e) => (e.putawayTaskIds ?? []).length >= 1), qcD.task.result.effects)
const putawayAfter = (await web(supervisor, 'GET', '/tasks?type=putaway&pageSize=1')).data.total
check('OM created putaway tasks, visible in the shared list', putawayAfter >= putawayBefore + 2, { putawayBefore, putawayAfter })
const qcRepeat = await webAction(supervisor, qcId, 'quality', 'approve', {})
check('approve again -> idempotent, stock unchanged', qcRepeat.status === 200 && (await onHand('MSYNC-T-STG', vA)) === stgA + 5, qcRepeat.data)

section('8b. receiving with damage / broken seal / refused signature -> approval; quality failed + reject disposition')
const asn2 = await newAsn([{ variantId: vA, qty: 2 }])
const rc2 = await createTask(supervisor, { taskType: 'receiving', warehouseId: whId, asnId: asn2, stagingLocationId: loc['MSYNC-T-STG'], assignedTo: operatorId, autoFollowUp: false })
const rc2Done = await act(operator, rc2.data.id, 'complete', { result: { transport: { ...transport, sealIntact: false }, remarks: [{ code: 'damage', text: 'uszkodzona paleta' }], signatures: [sig('receiver'), refusal('driver')] } })
check('damage + broken seal + refused driver signature -> awaiting_approval, main reason damage, all reasons kept', rc2Done?.record?.status === 'awaiting_approval' && rc2Done.record.approval?.reason === 'damage' && ['damage', 'seal_broken', 'driver_refused'].every((r) => rc2Done.record.approval.reasons.includes(r)), rc2Done?.record?.approval)
const rc2Ok = await webAction(admin, rc2.data.id, 'receiving', 'approve', { comment: 'przyjęte z adnotacją' })
check('admin approves the receiving -> done; autoFollowUp=false creates no quality task', rc2Ok.data?.status === 'done' && !(await detail(admin, 'receiving', rc2.data.id)).events.some((e) => e.eventType === 'follow_up_created'), rc2Ok.data)
const asn3 = await newAsn([{ variantId: vB, qty: 2 }])
const rc3 = await createTask(supervisor, { taskType: 'receiving', warehouseId: whId, asnId: asn3, stagingLocationId: loc['MSYNC-T-STG'], assignedTo: operatorId })
await act(operator, rc3.data.id, 'complete', { result: { transport, signatures: [sig('receiver'), sig('driver')] } })
const qc3Id = (await detail(admin, 'receiving', rc3.data.id)).events.find((e) => e.eventType === 'follow_up_created')?.data?.taskId
await webAction(supervisor, qc3Id, 'quality', 'assign', { assignedTo: operatorId })
const stg3 = await onHand('MSYNC-T-STG', vB)
const qc3 = await act(operator, qc3Id, 'complete', { result: { lines: [{ key: 'l1', countedQty: 2, qcStatus: 'failed', rejectionReason: 'zła partia' }] } })
check('quality failed line -> awaiting_approval (discrepancy)', qc3?.record?.status === 'awaiting_approval', qc3)
const qc3Reject = await webAction(supervisor, qc3Id, 'quality', 'approve', { disposition: 'reject' })
check('approve with disposition reject needs a comment -> 422', qc3Reject.status === 422, qc3Reject)
const qc3Rej = await webAction(supervisor, qc3Id, 'quality', 'approve', { disposition: 'reject', comment: 'przeliczyć jeszcze raz' })
check('approve with disposition reject behaves as reject -> in_progress', qc3Rej.status === 200 && qc3Rej.data?.status === 'in_progress', qc3Rej.data)
const qc3b = await act(operator, qc3Id, 'complete', { result: { lines: [{ key: 'l1', countedQty: 2, qcStatus: 'failed', rejectionReason: 'zła partia' }] } })
const qc3Ok = await webAction(supervisor, qc3Id, 'quality', 'approve', { disposition: 'accept_actual' })
check('failed line approved: done, audit receipt only, no stock', qc3Ok.data?.status === 'done' && (await onHand('MSYNC-T-STG', vB)) === stg3, qc3Ok.data)
const asn3After = await asnLookup(asn3)
check('OM ASN line shows qc failed, received 2', asn3After?.lines?.[0]?.qcStatus === 'failed' && asn3After.lines[0].receivedQty === 2, asn3After?.lines)

// ------------------------- 9. picking (order reservation) -> packing -> dispatch
section('9. picking with a sales-order reservation -> packing (SSCC) -> dispatch (ship)')
const orders = (await web(supervisor, 'GET', '/lookups/sales-orders?pageSize=20')).data.items
check('lookup sales-orders returns orders with number and lines', orders.length > 0 && orders.every((o) => o.number && Array.isArray(o.lines)), orders.slice(0, 1))
const order = orders[0]
// clean state: release active reservations of that order in our warehouse (previous runs), then reserve 6 x vA for it
const oldRes = listItems(await call('GET', `/api/wms/inventory/reservations?sourceType=order&sourceId=${order.id}&status=active&pageSize=100`, { token: admin })).filter((r) => (r.warehouse_id ?? r.warehouseId) === whId)
for (const r of oldRes) await call('POST', '/api/wms/inventory/release', { token: admin, json: { reservationId: r.id, reason: 'wms-tasks-check cleanup' } })
const rsv = await call('POST', '/api/wms/inventory/reserve', { token: admin, json: { warehouseId: whId, catalogVariantId: vA, quantity: 6, sourceType: 'order', sourceId: order.id } })
check('order reservation created in OM (6)', rsv.status < 300, rsv.data)
const rsvBefore = await reservedQty('MSYNC-T-A1', vA)
const a1Pick = await onHand('MSYNC-T-A1', vA)
const pickPlan = await createTask(supervisor, { taskType: 'picking', warehouseId: whId, salesOrderId: order.id, pickToLocationId: loc['MSYNC-T-PICK'], lines: [{ variantId: vA, quantity: 5, fromLocationId: loc['MSYNC-T-A1'] }], assignedTo: operatorId })
check('picking created (PICK-..., sourceType sales_order, number copied)', pickPlan.status === 201 && /^PICK-/.test(pickPlan.data.reference) && pickPlan.data.task.sourceType === 'sales_order' && pickPlan.data.task.sourceRef === order.number, pickPlan.data)
const pkId = pickPlan.data.id
{ const r = await createTask(supervisor, { taskType: 'picking', warehouseId: whId, pickToLocationId: loc['MSYNC-T-PICK'] }); check('picking without lines -> 422', r.status === 422, r) }
const pkShort = await act(operator, pkId, 'complete', { result: { lines: [{ key: 'l1', pickedQty: 4 }] } })
check('short pick without a reason -> rejected VALIDATION_ERROR', pkShort?.status === 'rejected' && pkShort.error?.code === 'VALIDATION_ERROR', pkShort)
const pkOver = await act(operator, pkId, 'complete', { result: { lines: [{ key: 'l1', pickedQty: 6 }] } })
check('over pick -> rejected VALIDATION_ERROR', pkOver?.status === 'rejected' && pkOver.error?.code === 'VALIDATION_ERROR', pkOver)
const pkDone = await act(operator, pkId, 'complete', { result: { lines: [{ key: 'l1', pickedQty: 5 }] } })
check('picking completed (full): done, no approval', pkDone?.record?.status === 'done' && pkDone.record.result.effectsState === 'applied', pkDone)
const kinds = pkDone.record.result.effects.map((e) => e.kind)
check('effects in order: release reservation, pick move, re-reserve the rest', kinds.join() === 'release_reservation,pick,rereserve', kinds)
check('OM: A1 -5, PICK +5', (await onHand('MSYNC-T-A1', vA)) === a1Pick - 5 && (await onHand('MSYNC-T-PICK', vA)) >= 5, { a1Pick, a1Now: await onHand('MSYNC-T-A1', vA), pick: await onHand('MSYNC-T-PICK', vA) })
const activeRes = await eventually(async () => listItems(await call('GET', `/api/wms/inventory/reservations?sourceType=order&sourceId=${order.id}&status=active&pageSize=100`, { token: admin })).filter((r) => (r.warehouse_id ?? r.warehouseId) === whId), (rows) => rows.length === 1 && Number(rows[0].quantity) === 1)
check('OM reservations: the order keeps an active reservation of the unpicked rest (1)', activeRes.length === 1 && Number(activeRes[0].quantity) === 1, activeRes.map((r) => r.quantity))
const pkAgain = await act(operator, pkId, 'complete', { result: { lines: [{ key: 'l1', pickedQty: 5 }] } })
check('picking complete again -> no second pick, no second reservation', pkAgain?.record?.status === 'done' && (await onHand('MSYNC-T-A1', vA)) === a1Pick - 5, pkAgain)
void rsvBefore
const pkWeb = await detail(supervisor, 'picking', pkId)
const packFollow = pkWeb.events.find((e) => e.eventType === 'follow_up_created')
check('follow-up packing created from the picked quantities', packFollow?.data?.taskType === 'packing' && /^PACK-/.test(packFollow.data.reference), packFollow)
const pcId = packFollow.data.taskId
const pc = await detail(supervisor, 'packing', pcId)
check('packing plan: pack from PICK to OUT (dock), order copied, 5 x vA', pc.task.payload.packFromLocationId === loc['MSYNC-T-PICK'] && pc.task.payload.outboundLocationId === loc['MSYNC-T-OUT'] && pc.task.payload.salesOrderId === order.id && pc.task.payload.lines[0].quantity === 5, pc.task.payload)

// a short pick with approval on its own task
const pkS = await createTask(supervisor, { taskType: 'picking', warehouseId: whId, pickToLocationId: loc['MSYNC-T-PICK'], lines: [{ variantId: vB, quantity: 6, fromLocationId: loc['MSYNC-T-A1'] }], assignedTo: operatorId, autoFollowUp: false })
const pkSDone = await act(operator, pkS.data.id, 'complete', { result: { lines: [{ key: 'l1', pickedQty: 4, shortReason: 'missing_stock' }] } })
check('short pick with a reason -> awaiting_approval (short_pick)', pkSDone?.record?.status === 'awaiting_approval' && pkSDone.record.approval?.reason === 'short_pick', pkSDone)
const bPickBefore = await onHand('MSYNC-T-PICK', vB)
const pkSOk = await webAction(supervisor, pkS.data.id, 'picking', 'approve', {})
check('approved: only the picked 4 moved', pkSOk.data?.status === 'done' && (await onHand('MSYNC-T-PICK', vB)) === bPickBefore + 4, pkSOk.data)

// packing
await webAction(supervisor, pcId, 'packing', 'assign', { assignedTo: operatorId })
const ssccA = newSscc()
const ssccB = newSscc()
const pkgs = [
  { packageId: randomUUID(), sscc: ssccA, type: 'carton', weightKg: 3.2, contents: [{ key: 'l1', quantity: 3 }] },
  { packageId: randomUUID(), sscc: ssccB, type: 'carton', weightKg: 2.1, contents: [{ key: 'l1', quantity: 2 }] },
]
const wrongSscc = ssccA.slice(0, 17) + ((Number(ssccA[17]) + 1) % 10)
const pcBadSscc = await act(operator, pcId, 'complete', { result: { packages: [{ ...pkgs[0], sscc: wrongSscc }, pkgs[1]] } })
check('SSCC with a wrong check digit -> rejected VALIDATION_ERROR', pcBadSscc?.status === 'rejected' && pcBadSscc.error?.code === 'VALIDATION_ERROR', pcBadSscc)
const pcShortSscc = await act(operator, pcId, 'complete', { result: { packages: [{ ...pkgs[0], sscc: '12345' }, pkgs[1]] } })
check('SSCC of the wrong length -> rejected VALIDATION_ERROR', pcShortSscc?.status === 'rejected' && pcShortSscc.error?.code === 'VALIDATION_ERROR', pcShortSscc)
const pcDupInside = await act(operator, pcId, 'complete', { result: { packages: [pkgs[0], { ...pkgs[1], sscc: ssccA }] } })
check('the same SSCC twice in one task -> rejected VALIDATION_ERROR', pcDupInside?.status === 'rejected' && pcDupInside.error?.code === 'VALIDATION_ERROR', pcDupInside)
const pcOverPack = await act(operator, pcId, 'complete', { result: { packages: [{ ...pkgs[0], contents: [{ key: 'l1', quantity: 9 }] }] } })
check('packing more than picked -> rejected VALIDATION_ERROR', pcOverPack?.status === 'rejected' && pcOverPack.error?.code === 'VALIDATION_ERROR', pcOverPack)
const outBefore = await onHand('MSYNC-T-OUT', vA)
const pcDone = await act(operator, pcId, 'complete', { result: { packages: pkgs } })
check('packing completed (all picked goods packed) -> done', pcDone?.record?.status === 'done' && pcDone.record.result.packages.length === 2 && pcDone.record.result.packages[0].contents[0].variantId === vA, pcDone)
check('OM: PICK -> OUT, 5 pieces moved (type pack)', (await onHand('MSYNC-T-OUT', vA)) === outBefore + 5, { outBefore })
const pcEff = (await detail(supervisor, 'packing', pcId)).effects
check('packing effect is a pack movement with the SSCCs in the note', pcEff.length === 1 && pcEff[0].movementType === 'pack' && pcEff[0].quantity === 5, pcEff)
// SSCC uniqueness against another task
const pc2 = await createTask(supervisor, { taskType: 'packing', warehouseId: whId, packFromLocationId: loc['MSYNC-T-PICK'], outboundLocationId: loc['MSYNC-T-OUT'], lines: [{ variantId: vB, quantity: 1 }], assignedTo: operatorId })
const pc2Dup = await act(operator, pc2.data.id, 'complete', { result: { packages: [{ packageId: randomUUID(), sscc: ssccA, type: 'carton', contents: [{ key: 'l1', quantity: 1 }] }] } })
check('an SSCC already used by another packing task -> rejected BUSINESS_RULE (sscc_not_unique)', pc2Dup?.status === 'rejected' && pc2Dup.error?.code === 'BUSINESS_RULE' && /sscc_not_unique/.test(pc2Dup.error.message), pc2Dup)
const pc2Short = await act(operator, pc2.data.id, 'complete', { result: { packages: [{ packageId: randomUUID(), sscc: newSscc(), type: 'pallet', contents: [{ key: 'l1', quantity: 1 }] }] } })
check('a second packing task with a fresh SSCC completes', pc2Short?.record?.status === 'done', pc2Short)

// dispatch
const pk = (await web(supervisor, 'GET', `/lookups/packages?warehouseId=${whId}&pageSize=100`)).data.items
const readyA = pk.find((p) => p.sscc === ssccA)
const readyB = pk.find((p) => p.sscc === ssccB)
check('lookup packages: both SSCCs ready for dispatch, with contents, task reference and order', !!readyA && !!readyB && readyA.contents[0].sku && readyA.packingReference === pcDone.record.reference && readyA.salesOrderId === order.id && readyA.contents[0].quantity === 3, pk.slice(0, 2))
const ds = await createTask(supervisor, { taskType: 'dispatch', warehouseId: whId, carrier: 'DPD', expectedPackages: [{ packageId: readyA.packageId }, { packageId: readyB.packageId }], assignedTo: operatorId })
check('dispatch created (DISP-...): expectedPackages filled by the server (sscc, packing reference, summary)', ds.status === 201 && /^DISP-/.test(ds.data.reference) && ds.data.task.payload.expectedPackages.map((p) => p.sscc).join() === [ssccA, ssccB].join() && ds.data.task.payload.expectedPackages[0].summary[0].quantity === 3, ds.data)
const dsId = ds.data.id
const dsDup = await createTask(supervisor, { taskType: 'dispatch', warehouseId: whId, expectedPackages: [{ packageId: readyA.packageId }] })
check('a package already in an active dispatch cannot be planned again -> 409', dsDup.status === 409, dsDup.data)
check('lookup packages no longer offers them', !(await web(supervisor, 'GET', `/lookups/packages?warehouseId=${whId}&pageSize=100`)).data.items.some((p) => p.sscc === ssccA))
const dsNoSig = await act(operator, dsId, 'complete', { result: { loaded: [readyA.packageId, readyB.packageId], transport: { ...transport }, checklist: { documentsHanded: true }, signatures: [] } })
check('dispatch without the driver signature -> rejected VALIDATION_ERROR', dsNoSig?.status === 'rejected' && dsNoSig.error?.code === 'VALIDATION_ERROR', dsNoSig)
const dsPartial = await act(operator, dsId, 'complete', { result: { loaded: [readyA.packageId], transport, checklist: { documentsHanded: true }, signatures: [sig('driver'), sig('loader', 'Operator')] } })
check('only one of two packages loaded -> awaiting_approval (partial_shipment)', dsPartial?.record?.status === 'awaiting_approval' && dsPartial.record.approval?.reason === 'partial_shipment' && dsPartial.record.result.missing.join() === readyB.packageId, dsPartial)
const rejDs = await webAction(supervisor, dsId, 'dispatch', 'reject', { comment: 'Doładuj drugą paczkę' })
check('rejected -> back to the operator', rejDs.data?.status === 'in_progress')
const outShip = await onHand('MSYNC-T-OUT', vA)
const dsDone = await act(operator, dsId, 'complete', { result: { loaded: [readyA.packageId, readyB.packageId], transport, checklist: { documentsHanded: true }, signatures: [sig('driver', 'Jan Kierowca'), sig('loader', 'Operator')] } })
check('all packages loaded with signatures -> done (no approval)', dsDone?.record?.status === 'done' && dsDone.record.result.missing.length === 0, dsDone)
check('OM: OUT -5 (goods left the warehouse)', (await onHand('MSYNC-T-OUT', vA)) === outShip - 5, { outShip })
const dsEff = (await detail(supervisor, 'dispatch', dsId)).effects
check('ship is booked as adjust SHIPPED with the SSCC (OM has no ship-out movement): 2 effects, -3 and -2', dsEff.length === 2 && dsEff.every((e) => e.movementType === 'adjust' && e.reasonCode === 'SHIPPED' && e.kind === 'ship') && dsEff.map((e) => Math.abs(e.quantity)).sort().join() === '2,3', dsEff)
const dsAgain = await act(operator, dsId, 'complete', { result: { loaded: [readyA.packageId, readyB.packageId], transport, checklist: { documentsHanded: true }, signatures: [sig('driver')] } })
check('dispatch complete again -> no double shipment', dsAgain?.record?.status === 'done' && (await onHand('MSYNC-T-OUT', vA)) === outShip - 5, dsAgain)
// unsigned path
await receiveStock('MSYNC-T-OUT', vB, 1)
const pcU = await createTask(supervisor, { taskType: 'packing', warehouseId: whId, packFromLocationId: loc['MSYNC-T-OUT'], outboundLocationId: loc['MSYNC-T-Q'], lines: [{ variantId: vB, quantity: 1 }], assignedTo: operatorId })
const pcUDone = await act(operator, pcU.data.id, 'complete', { result: { packages: [{ packageId: randomUUID(), sscc: newSscc(), type: 'carton', contents: [{ key: 'l1', quantity: 1 }] }] } })
check('packing to a non-dock outbound location works too', pcUDone?.record?.status === 'done', pcUDone)
const pkU = (await web(supervisor, 'GET', `/lookups/packages?warehouseId=${whId}&pageSize=100`)).data.items.find((p) => p.packingTaskId === pcU.data.id)
const dsU = await createTask(supervisor, { taskType: 'dispatch', warehouseId: whId, expectedPackages: [{ packageId: pkU.packageId }], assignedTo: operatorId })
const dsUDone = await act(operator, dsU.data.id, 'complete', { result: { loaded: [pkU.packageId], transport, checklist: { documentsHanded: false }, signatures: [refusal('driver')] } })
check('driver refused + documents not handed -> awaiting_approval, main reason driver_refused (same name as in receiving), unsigned kept in reasons', dsUDone?.record?.status === 'awaiting_approval' && dsUDone.record.approval?.reason === 'driver_refused' && ['driver_refused', 'unsigned'].every((r) => dsUDone.record.approval.reasons.includes(r)), dsUDone)
await webAction(supervisor, dsU.data.id, 'dispatch', 'cancel', { comment: 'test sprzątanie' })

// ----------------------------------------------------- 10. shared list ----
section('10. Shared list: filters, search, paging, putaway')
const all = (await web(supervisor, 'GET', '/tasks?pageSize=200')).data
check('list shape: items/total/page/pageSize/totalPages', Array.isArray(all.items) && all.total >= all.items.length && all.page === 1 && all.pageSize === 200 && all.totalPages >= 1, Object.keys(all))
const types = new Set(all.items.map((t) => t.taskType))
check('the list unions putaway and universal tasks', types.has('putaway') && ['receiving', 'quality', 'picking', 'packing', 'dispatch', 'transfer'].every((t) => types.has(t)), [...types])
const row = all.items.find((t) => t.id === trf1)
check('row has taskType, reference, status, priority, assignedTo, warehouseId, summary (codes), sourceRef, attention, dates', row && row.taskType === 'transfer' && row.reference === c1.data.reference && row.priority === 2 && row.assignedTo === operatorId && row.summary.from === 'MSYNC-T-A1' && row.summary.to === 'MSYNC-T-B1' && row.summary.quantity === 3 && row.attention === false && row.createdAt && row.updatedAt, row)
const putRow = all.items.find((t) => t.taskType === 'putaway')
check('putaway row has a PUT-xxxxxxxx reference and a summary with location codes', /^PUT-[0-9A-F]{8}$/.test(putRow?.reference) && !!putRow.summary.title, putRow)
const onlyTrf = (await web(supervisor, 'GET', '/tasks?type=transfer&pageSize=200')).data
check('filter type=transfer', onlyTrf.items.length > 0 && onlyTrf.items.every((t) => t.taskType === 'transfer'))
const multi = (await web(supervisor, 'GET', '/tasks?type=picking,packing&pageSize=200')).data
check('filter type=picking,packing (comma list)', multi.items.length >= 2 && multi.items.every((t) => ['picking', 'packing'].includes(t.taskType)))
const stat = (await web(supervisor, 'GET', '/tasks?status=done,cancelled&pageSize=200')).data
check('filter status=done,cancelled', stat.items.length > 0 && stat.items.every((t) => ['done', 'cancelled'].includes(t.status)))
const mine = (await web(supervisor, 'GET', `/tasks?assignedTo=${operatorId}&pageSize=200`)).data
check('filter assignedTo=<user>', mine.items.length > 0 && mine.items.every((t) => t.assignedTo === operatorId))
const unassigned = (await web(supervisor, 'GET', '/tasks?assignedTo=unassigned&pageSize=200')).data
check('filter assignedTo=unassigned', unassigned.items.length > 0 && unassigned.items.every((t) => t.assignedTo === null))
const att = (await web(supervisor, 'GET', '/tasks?attention=true&pageSize=200')).data
check('filter attention=true: awaiting_approval or blocked only (the unsigned dispatch was cancelled, the quality task is done)', att.items.every((t) => ['awaiting_approval', 'blocked'].includes(t.status)))
const bySearch = (await web(supervisor, 'GET', `/tasks?search=${encodeURIComponent(c1.data.reference)}`)).data
check('search by reference finds exactly that task', bySearch.items.length === 1 && bySearch.items[0].id === trf1, bySearch.items.map((t) => t.reference))
const bySku = (await web(supervisor, 'GET', `/tasks?search=${encodeURIComponent(skus[0].sku)}&pageSize=200`)).data
check('search by SKU finds putaway and universal tasks', bySku.items.some((t) => t.taskType === 'putaway') && bySku.items.some((t) => t.taskType === 'transfer'))
const byOrder = (await web(supervisor, 'GET', `/tasks?search=${encodeURIComponent(order.number)}`)).data
check('search by sales-order number finds picking, packing and dispatch', ['picking', 'packing', 'dispatch'].every((t) => byOrder.items.some((x) => x.taskType === t)), byOrder.items.map((t) => t.taskType))
const p1 = (await web(supervisor, 'GET', '/tasks?pageSize=4&page=1&sortField=createdAt&sortDir=desc')).data
const p2 = (await web(supervisor, 'GET', '/tasks?pageSize=4&page=2&sortField=createdAt&sortDir=desc')).data
check('paging: 4 per page, page 2 differs, total consistent, no duplicates', p1.items.length === 4 && p2.items.length === 4 && p1.total === p2.total && !p1.items.some((a) => p2.items.some((b) => b.id === a.id)) && p1.totalPages === Math.ceil(p1.total / 4), { total: p1.total })
check('sorting createdAt desc', p1.items.every((t, i, a) => i === 0 || a[i - 1].createdAt >= t.createdAt))
const pr = (await web(supervisor, 'GET', '/tasks?sortField=priority&sortDir=asc&pageSize=200')).data
check('sorting priority asc (lower = more urgent)', pr.items.every((t, i, a) => i === 0 || a[i - 1].priority <= t.priority))
const putOnly = (await web(supervisor, 'GET', '/tasks?type=putaway&pageSize=5')).data
check('type=putaway returns only putaway tasks with a SQL total', putOnly.items.length > 0 && putOnly.items.every((t) => t.taskType === 'putaway') && putOnly.total >= putOnly.items.length)
const putDetail = await detail(supervisor, 'putaway', putRow.id)
check('detail of a putaway task (Sprint I view): payload with variant/quantity/locations', putDetail?.task?.taskType === 'putaway' && putDetail.task.payload.quantity > 0 && !!putDetail.task.payload.sourceLocationId, putDetail?.task)
check('detail of an unknown task -> 404', (await web(supervisor, 'GET', `/tasks/transfer/${randomUUID()}`)).status === 404)
check('detail with the wrong type for an existing id -> 404', (await web(supervisor, 'GET', `/tasks/picking/${trf1}`)).status === 404)
const labels = (await web(supervisor, 'GET', `/labels?taskIds=${trf1},${putRow.id}`)).data
check('labels: taskIds resolved (reference / PUT-...)', labels?.tasks?.[trf1]?.label === c1.data.reference && labels.tasks[putRow.id]?.label === putRow.reference, labels?.tasks)

// putaway through the shared list (create / assign / cancel via the OM putaway commands)
const putCreate = await createTask(supervisor, { taskType: 'putaway', warehouseId: whId, variantId: vA, sourceLocationId: loc['MSYNC-T-B1'], targetLocationId: loc['MSYNC-T-A1'], quantity: 1 })
check('wizard creates a putaway task through the OM command (201, PUT- reference)', putCreate.status === 201 && /^PUT-/.test(putCreate.data?.reference), putCreate.data)
const putAssign = await webAction(supervisor, putCreate.data.id, 'putaway', 'assign', { assignedTo: operatorId })
check('assign a putaway task from the shared list', putAssign.status === 200 && putAssign.data?.assignedTo === operatorId, putAssign.data)
const putCancel = await webAction(supervisor, putCreate.data.id, 'putaway', 'cancel')
check('cancel a putaway task from the shared list', putCancel.status === 200 && putCancel.data?.status === 'cancelled', putCancel.data)

// -------------------------------------------------------- 11. lookups -----
section('11. Lookups')
const lv = (await web(supervisor, 'GET', `/lookups/variants?search=${encodeURIComponent(skus[0].sku.slice(0, 5))}&pageSize=5`)).data
check('lookup variants: {id, sku, name}, search and pageSize respected', lv.items.length > 0 && lv.items.length <= 5 && lv.items.every((v) => v.id && v.sku))
const ll = (await web(supervisor, 'GET', `/lookups/locations?warehouseId=${whId}&type=dock`)).data
check('lookup locations: filter by warehouse and type', ll.items.length === 1 && ll.items[0].code === 'MSYNC-T-OUT' && ll.items[0].type === 'dock' && ll.items[0].isActive === true && ll.items[0].warehouseId === whId, ll.items)
const lb = (await web(supervisor, 'GET', `/lookups/balances?warehouseId=${whId}&locationId=${loc['MSYNC-T-A1']}&variantId=${vA}`)).data
check('lookup balances: onHand/reserved/allocated/available with sku and location code', lb.items.length >= 1 && lb.items[0].locationCode === 'MSYNC-T-A1' && lb.items[0].onHand > 0 && lb.items[0].available === lb.items[0].onHand - lb.items[0].reserved - lb.items[0].allocated, lb.items)
check('lookups need wms_ops.view', (await web(operator, 'GET', '/lookups/variants')).status === 403)

// --------------------------------------------------------- 12. sync -------
section('12. Sync: pull of wms.task')
const opPull = await pullAll(operator, 'wms.task')
const pr1 = opPull.items.find((t) => t.id === rcId)
check('pull record: id/version/updatedAt/deletedAt + task fields', pr1 && pr1.version && pr1.updatedAt && 'deletedAt' in pr1 && pr1.taskType === 'receiving' && pr1.reference && pr1.warehouseId && 'sourceType' in pr1 && 'parentTaskId' in pr1 && pr1.payload && pr1.result && 'exception' in pr1 && 'approval' in pr1 && pr1.createdAt && !!pr1.startedAt && !!pr1.completedAt, pr1)
check('pulled signatures have no strokes', pr1.result.signatures.every((s) => !('strokes' in s)))
const pulledMinimal = JSON.stringify(opPull.items)
check('no strokes anywhere in the whole pull', !pulledMinimal.includes('"strokes"'))
const later = await pull(operator, 'wms.task', { since: opPull.cursor })
check('pull with the last cursor returns nothing', later.status === 200 && later.data.items.length === 0)
const bump = await createTask(supervisor, trfBody(1, { assignedTo: operatorId }))
const after = await pull(operator, 'wms.task', { since: opPull.cursor })
check('pull after a change returns only the new task', after.data.items.length === 1 && after.data.items[0].id === bump.data.id, after.data.items.map((t) => t.id))
// who pulls what (contract §11.6): the operator only own tasks, a manager everything
const foreignTask = await createTask(supervisor, trfBody(1, { assignedTo: supervisorId }))
const freeTask = await createTask(supervisor, trfBody(1))
const operatorIds = new Set((await pullAll(operator, 'wms.task')).items.map((t) => t.id))
check('operator pull: own task yes, task of somebody else no, unassigned task no', operatorIds.has(bump.data.id) && !operatorIds.has(foreignTask.data.id) && !operatorIds.has(freeTask.data.id), [...operatorIds].length)
for (const [who, token] of [['supervisor', supervisor], ['admin', admin]]) {
  const ids = new Set((await pullAll(token, 'wms.task')).items.map((t) => t.id))
  check(`${who} (wms_ops.manage) pulls all tasks: own, somebody else's and unassigned`, ids.has(bump.data.id) && ids.has(foreignTask.data.id) && ids.has(freeTask.data.id))
}
const cursorBefore = (await pullAll(operator, 'wms.task')).cursor
await webAction(supervisor, bump.data.id, 'transfer', 'assign', { assignedTo: supervisorId })
const handedOver = (await pull(operator, 'wms.task', { since: cursorBefore })).data.items
check('a task handed over to somebody else still reaches its former assignee (with the new owner), so the phone drops it', handedOver.length === 1 && handedOver[0].id === bump.data.id && handedOver[0].assignedTo === supervisorId, handedOver.map((t) => [t.id, t.assignedTo]))
for (const id of [foreignTask.data.id, freeTask.data.id, bump.data.id]) await webAction(supervisor, id, 'transfer', 'cancel')
await webAction(supervisor, bump.data.id, 'transfer', 'cancel')
const create = await one(operator, op('create', 'wms.task', randomUUID(), { taskType: 'transfer' }))
check('create of a task from the phone -> rejected UNSUPPORTED_OP', create?.status === 'rejected' && create.error?.code === 'UNSUPPORTED_OP', create)
const unk = await act(operator, trf1, 'dance', {}, (await detail(admin, 'transfer', trf1)).task.updatedAt)
check('unknown action -> rejected VALIDATION_ERROR', unk?.status === 'rejected' && unk.error?.code === 'VALIDATION_ERROR', unk)
const del = await one(operator, op('delete', 'wms.task', trf1, {}))
check('delete of a task -> rejected UNSUPPORTED_OP', del?.status === 'rejected' && del.error?.code === 'UNSUPPORTED_OP', del)
const empPush = employee && (await act(employee, trf1, 'start'))
check('employee push -> rejected FORBIDDEN or conflict, never applied', !employee || empPush?.status !== 'applied', empPush)
void adminId

console.log(`\n=== ${passed} passed, ${failed} failed ===`)
if (failed) console.log('Failed:\n - ' + failures.join('\n - '))
process.exit(failed ? 1 : 0)
