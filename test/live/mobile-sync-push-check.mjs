// Live checks of POST /api/mobile_sync/push (docs/sync-contract.md §3).
import { randomUUID } from 'node:crypto'
const BASE = process.argv[2] ?? 'http://localhost:3000'
const log = (title, data) => console.log(`\n### ${title}\n` + JSON.stringify(data, null, 2))

async function call(method, path, { token, json, form } = {}) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  let body
  if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json) }
  if (form) body = form
  const res = await fetch(BASE + path, { method, headers, body })
  const text = await res.text()
  try { return { status: res.status, data: JSON.parse(text) } } catch { return { status: res.status, data: text } }
}

const form = new FormData()
form.set('email', 'admin@acme.com'); form.set('password', 'secret'); form.set('remember', 'true')
const token = (await call('POST', '/api/auth/login', { form })).data.token
const customerId = (await call('GET', '/api/customers/people?pageSize=1', { token })).data.items[0].id
const push = (...operations) => call('POST', '/api/mobile_sync/push', { token, json: { operations } })
const short = (r) => ({ http: r.status, results: r.data?.results?.map((x) => ({ status: x.status, replayed: x.replayed, code: x.error?.code, newVersion: x.newVersion, serverVersion: x.serverVersion, recordId: x.record?.id ?? x.serverRecord?.id })) ?? r.data })

const clientId = randomUUID()
const marker = `mobile_sync check ${clientId.slice(0, 8)}`
const createOp = { opId: randomUUID(), opType: 'create', entityType: 'customers.comment', entityId: clientId, baseVersion: null, payload: { customerId, body: marker } }

const c1 = await push(createOp)
log('1. create (client UUID)', { ...short(c1), record: c1.data?.results?.[0]?.record })
const v1 = c1.data.results[0].newVersion

const c2 = await push(createOp)
log('2. same create again (lost response, retry)', short(c2))
const list = await call('GET', `/api/customers/comments?entityId=${customerId}&pageSize=100`, { token })
log('2b. comments with this body on the server', list.data.items.filter((c) => c.body === marker).length)

const c3 = await push({ ...createOp, payload: { customerId, body: 'other body' } })
log('3. same opId, different payload', short(c3))

const u1 = await push({ opId: randomUUID(), opType: 'update', entityType: 'customers.comment', entityId: clientId, baseVersion: v1, payload: { body: 'edit 1' } })
log('4. update with current version', short(u1))
const v2 = u1.data.results[0].newVersion

const u2 = await push({ opId: randomUUID(), opType: 'update', entityType: 'customers.comment', entityId: clientId, baseVersion: v1, payload: { body: 'stale edit' } })
log('5. update with stale version', { ...short(u2), serverRecordBody: u2.data.results[0].serverRecord?.body })

let base = v2
const rounds = []
for (let round = 0; round < 5; round++) {
  const mk = (who) => push({ opId: randomUUID(), opType: 'update', entityType: 'customers.comment', entityId: clientId, baseVersion: base, payload: { body: `race ${who} ${round}` } })
  const [a, b] = await Promise.all([mk('A'), mk('B')])
  const ra = a.data.results[0], rb = b.data.results[0]
  rounds.push({ round, a: ra.status, b: rb.status })
  base = (ra.status === 'applied' ? ra : rb).newVersion ?? base
}
log('6. two concurrent updates, same base version (5 rounds)', rounds)

const bad = await push({ opId: randomUUID(), opType: 'create', entityType: 'customers.comment', entityId: randomUUID(), baseVersion: null, payload: { customerId, body: '' } })
log('7. create with empty body', { ...short(bad), details: bad.data.results?.[0]?.error })

const unk = await push({ opId: randomUUID(), opType: 'create', entityType: 'sales.order', entityId: randomUUID(), payload: {} })
log('8. unknown entityType', short(unk))

const d1 = await push({ opId: randomUUID(), opType: 'delete', entityType: 'customers.comment', entityId: clientId, baseVersion: base, payload: {} })
log('9. delete with current version', short(d1))
const d2 = await push({ opId: randomUUID(), opType: 'delete', entityType: 'customers.comment', entityId: clientId, baseVersion: base, payload: {} })
log('10. delete again (new opId)', short(d2))
