// Seeds the Sprint I putaway demo in a running Open Mercato (idempotent where possible).
// Usage: node test/live/seed-putaway-demo.mjs [http://localhost:3000] [--tasks 2]
//
// 1. Accounts for the WMS roles: supervisor@acme.com (role supervisor) and operator@acme.com
//    (role operator), password `Demo-Wms-2026!` (OM's password policy rejects `secret`), in the demo organization of admin@acme.com.
// 2. Warehouse DEMO with a staging location (DEMO-STG) and bins DEMO-A-01..03.
// 3. The inbound scenario: an ASN is received into the staging location, which makes OM create
//    putaway tasks. The first task gets a target location (DEMO-A-01), the others do not (the
//    operator chooses). The tasks are left OPEN and unassigned: the supervisor assigns them in
//    the web panel, the operator then runs them on the phone.
// With --asn-only the script stops after creating the ASN: the goods are then received on the phone
// (the operator receives the ASN into the staging location), which is the real first step of the demo.
// Every run adds a fresh ASN (new tasks); accounts, warehouse and locations are reused.
import { randomUUID } from 'node:crypto'

const BASE = process.argv.find((a) => a.startsWith('http')) ?? 'http://localhost:3000'
const tasksFlag = process.argv.indexOf('--tasks')
const ROLE_PASSWORD = 'Demo-Wms-2026!'
const ASN_ONLY = process.argv.includes('--asn-only')
const TASKS = tasksFlag > 0 ? Math.max(1, Number(process.argv[tasksFlag + 1]) || 2) : 2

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
const { orgId, organizationId, tenantId } = claims(admin)
const organization = orgId ?? organizationId

// ---- 1. accounts ---------------------------------------------------------------------------
console.log('\n# Accounts')
for (const [email, role, name] of [
  ['supervisor@acme.com', 'supervisor', 'Kierownik magazynu'],
  ['operator@acme.com', 'operator', 'Operator magazynu'],
]) {
  let token = await login(email, ROLE_PASSWORD)
  if (!token) {
    const r = await call('POST', '/api/auth/users', {
      token: admin,
      json: { email, name, password: ROLE_PASSWORD, organizationId: organization, roles: [role] },
    })
    if (r.status >= 300) fail(`cannot create ${email}`, r)
    token = await login(email, ROLE_PASSWORD)
    if (!token) fail(`${email} was created but cannot log in`)
    console.log(`  ${email} created (role ${role})`)
  }
  // Idempotent: make sure the account really holds the role (an earlier run may have left it without).
  const put = await call('PUT', '/api/auth/users', { token: admin, json: { id: claims(token).sub, roles: [role] } })
  if (put.status >= 300) fail(`cannot assign role ${role} to ${email}`, put)
  console.log(`  ${email} has role ${role}`)
}

// ---- 2. warehouse -----------------------------------------------------------------------------
console.log('\n# Warehouse DEMO')
async function ensure(path, query, match, body) {
  const found = items(await call('GET', `${path}?${query}`, { token: admin })).find(match)
  if (found) return found.id
  const r = await call('POST', path, { token: admin, json: body })
  if (r.status >= 300) fail(`POST ${path}`, r)
  return r.data.id ?? r.data.result?.id
}
const whId = await ensure('/api/wms/warehouses', 'pageSize=100&search=DEMO', (w) => w.code === 'DEMO', {
  name: 'Magazyn Demo',
  code: 'DEMO',
  isActive: true,
  isPrimary: false,
})
const loc = {}
for (const [code, type] of [['DEMO-STG', 'staging'], ['DEMO-A-01', 'bin'], ['DEMO-A-02', 'bin'], ['DEMO-A-03', 'bin']]) {
  loc[code] = await ensure('/api/wms/locations', `pageSize=100&warehouseId=${whId}`, (l) => l.code === code, {
    warehouseId: whId,
    code,
    type,
    isActive: true,
  })
}
console.log('  ', whId, loc)

// ---- 3. inbound scenario ----------------------------------------------------------------------
console.log('\n# Inbound: ASN received into the staging location')
const skuPull = await call('GET', '/api/mobile_sync/pull?entityType=wms.sku&limit=200', { token: admin })
const skus = (skuPull.data?.items ?? []).filter((s) => !s.deletedAt && s.isActive)
if (skus.length < TASKS) fail('not enough active SKUs in the catalog', skus.length)
const chosen = skus.slice(0, TASKS)
const reference = 'DEMO-' + randomUUID().slice(0, 6).toUpperCase()
const qty = (i) => 4 + i * 2
const asn = await call('POST', '/api/wms/asns', {
  token: admin,
  json: {
    warehouseId: whId,
    status: 'in_transit',
    expectedAt: new Date(Date.now() + 3600_000).toISOString(),
    referenceNumber: reference,
    lines: chosen.map((s, i) => ({ catalogVariantId: s.id, expectedQty: qty(i), targetStagingLocationId: loc['DEMO-STG'] })),
  },
})
const asnId = asn.data?.id ?? asn.data?.asnId ?? asn.data?.result?.asnId
if (asn.status >= 300 || !asnId) fail('ASN create failed', asn)

if (ASN_ONLY) {
  console.log(`\n  ASN ${reference} created (status in_transit, ${chosen.length} line(s), target staging DEMO-STG). Receive it on the phone.`)
  for (const [i, s] of chosen.entries()) console.log(`   - ${s.sku}  expected ${qty(i)}`)
  process.exit(0)
}

const pullType = async (type) => (await call('GET', `/api/mobile_sync/pull?entityType=${type}&limit=500`, { token: admin })).data?.items ?? []
const lines = (await pullType('wms.receiving_line')).filter((l) => l.asnId === asnId)
for (const [i, line] of lines.entries()) {
  const r = await call('POST', '/api/mobile_sync/push', {
    token: admin,
    json: {
      operations: [
        {
          opId: randomUUID(),
          opType: 'update',
          entityType: 'wms.receiving_line',
          entityId: line.id,
          baseVersion: line.version,
          clientTimestamp: new Date().toISOString(),
          payload: {
            action: 'receive',
            receivedQty: line.expectedQty,
            targetReceivedQty: line.expectedQty,
            qcStatus: 'passed',
            targetStagingLocationId: loc['DEMO-STG'],
          },
        },
      ],
    },
  })
  const res = r.data?.results?.[0]
  if (res?.status !== 'applied') fail(`receiving line ${i + 1} failed`, res ?? r)
}

const tasks = (await pullType('wms.putaway_task')).filter((t) => t.warehouseId === whId && t.status === 'open' && t.sourceLocationId === loc['DEMO-STG'])
const fresh = tasks.filter((t) => chosen.some((s) => s.id === t.catalogVariantId)).slice(-TASKS)
if (!fresh.length) fail('no putaway task was created by the receipt', tasks)

// First task gets a suggested target location, the others are left for the operator to choose.
if (fresh[0]) {
  const put = await call('PUT', '/api/wms/putaway-tasks', { token: admin, json: { id: fresh[0].id, targetLocationId: loc['DEMO-A-01'], priority: 1 } })
  if (put.status >= 300) console.log('  (could not set the target of the first task)', put.status, JSON.stringify(put.data))
}

console.log(`\n  ASN ${reference}: ${lines.length} line(s) received into DEMO-STG, ${fresh.length} putaway task(s) open and unassigned:`)
for (const [i, t] of fresh.entries()) {
  const s = chosen.find((c) => c.id === t.catalogVariantId)
  console.log(`   - ${t.id}  ${s?.sku ?? t.catalogVariantId}  qty ${t.quantity}  DEMO-STG -> ${i === 0 ? 'DEMO-A-01 (target set, priority 1)' : 'any bin (operator chooses)'}`)
}
console.log(`
Next: sign in to the web panel as supervisor@acme.com / Demo-Wms-2026!, open the putaway queue and assign the
tasks to operator@acme.com. On the phone sign in as operator@acme.com / Demo-Wms-2026!.`)
