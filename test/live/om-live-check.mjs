// Live checks of Open Mercato behaviour assumed in docs/research-open-mercato.md.
// Usage: node om-live-check.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://localhost:3000'
const LOCK = 'x-om-ext-optimistic-lock-expected-updated-at'
const log = (title, data) => console.log(`\n### ${title}\n` + (typeof data === 'string' ? data : JSON.stringify(data, null, 2)))

async function call(method, path, { token, json, form, headers = {} } = {}) {
  const h = { ...headers }
  if (token) h.authorization = `Bearer ${token}`
  let body
  if (json) { h['content-type'] = 'application/json'; body = JSON.stringify(json) }
  if (form) body = form
  const res = await fetch(BASE + path, { method, headers: h, body })
  let data = await res.text()
  try { data = JSON.parse(data) } catch {}
  return { status: res.status, data }
}

// 1. Login (form-data, remember=true)
const form = new FormData()
form.set('email', 'admin@acme.com'); form.set('password', 'secret'); form.set('remember', 'true')
const login = await call('POST', '/api/auth/login', { form })
log('1. POST /api/auth/login', { status: login.status, keys: Object.keys(login.data ?? {}), hasToken: !!login.data?.token, hasRefresh: !!login.data?.refreshToken })
const token = login.data?.token
if (!token) { console.log(login.data); process.exit(1) }

// 1b. Refresh
const refresh = await call('POST', '/api/auth/session/refresh', { json: { refreshToken: login.data.refreshToken } })
log('1b. POST /api/auth/session/refresh', { status: refresh.status, keys: Object.keys(refresh.data ?? {}), expiresIn: refresh.data?.expiresIn })

// 2. Pick a customer
const people = await call('GET', '/api/customers/people?pageSize=1', { token })
const customer = people.data?.items?.[0]
log('2. GET /api/customers/people', { status: people.status, total: people.data?.total, firstId: customer?.id })
const entityId = customer?.id

// 3. Create comment
const created = await call('POST', '/api/customers/comments', { token, json: { entityId, body: 'PoC live check' } })
log('3. POST /api/customers/comments', created)
const id = created.data?.id

// 3b. Same POST again (retry with lost response) -> second record?
const dup = await call('POST', '/api/customers/comments', { token, json: { entityId, body: 'PoC live check' } })
log('3b. Same POST again (no idempotency key)', { status: dup.status, id: dup.data?.id, sameId: dup.data?.id === id })

// 4. Read updated_at
async function current() {
  const list = await call('GET', `/api/customers/comments?entityId=${entityId}&pageSize=100`, { token })
  return list.data?.items?.find((c) => c.id === id)
}
const before = await current()
log('4. Comment as listed', before)
const v0 = before?.updated_at ?? before?.updatedAt

// 5. Update with correct version
const upOk = await call('PUT', '/api/customers/comments', { token, json: { id, body: 'edit 1' }, headers: { [LOCK]: v0 } })
log('5. PUT with current updated_at', upOk)

// 6. Update with stale version -> expect 409
const upStale = await call('PUT', '/api/customers/comments', { token, json: { id, body: 'edit stale' }, headers: { [LOCK]: v0 } })
log('6. PUT with stale updated_at (expect 409)', upStale)

// 7. Two concurrent updates with the same (current) version
const v1 = (await current())?.updated_at
const runs = []
for (let round = 0; round < 5; round++) {
  const v = (await current())?.updated_at
  const [a, b] = await Promise.all([
    call('PUT', '/api/customers/comments', { token, json: { id, body: `race A ${round}` }, headers: { [LOCK]: v } }),
    call('PUT', '/api/customers/comments', { token, json: { id, body: `race B ${round}` }, headers: { [LOCK]: v } }),
  ])
  runs.push({ round, a: a.status, b: b.status, final: (await current())?.body })
}
log('7. Concurrent PUTs, same base version (5 rounds)', runs)

// 8. Update without header -> no check?
const noHdr = await call('PUT', '/api/customers/comments', { token, json: { id, body: 'no header' } })
log('8. PUT without lock header', { status: noHdr.status })

// 9. Validation error shape
const bad = await call('POST', '/api/customers/comments', { token, json: { entityId, body: '' } })
log('9. POST with empty body (validation)', bad)

// 10. Delete, then list (soft delete hidden?)
const del = await call('DELETE', `/api/customers/comments?id=${id}`, { token })
log('10. DELETE', { status: del.status, data: del.data })
log('10b. Listed after delete', (await current()) ?? 'not listed (hidden)')

// cleanup duplicate
if (dup.data?.id) await call('DELETE', `/api/customers/comments?id=${dup.data.id}`, { token })
void v1
