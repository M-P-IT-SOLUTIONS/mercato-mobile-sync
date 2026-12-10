// Live checks of GET /api/mobile_sync/pull (docs/sync-contract.md §4).
// Usage: node mobile-sync-pull-check.mjs [baseUrl]
import { randomUUID } from 'node:crypto'
const BASE = process.argv[2] ?? 'http://localhost:3000'
const ET = 'customers.comment'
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
const push = (op) => call('POST', '/api/mobile_sync/push', { token, json: { operations: [{ entityType: ET, opId: randomUUID(), payload: {}, ...op }] } })
const pull = (since, limit = 100) => call('GET', `/api/mobile_sync/pull?entityType=${ET}&limit=${limit}${since ? `&since=${encodeURIComponent(since)}` : ''}`, { token })
const brief = (items) => items.map((i) => ({ id: i.id, body: i.body, deletedAt: i.deletedAt }))

// 1. Full pull, paged by 2: no duplicates, ends with hasMore=false
let cursor = null, pages = 0, all = []
do {
  const page = await pull(cursor, 2)
  all.push(...page.data.items); cursor = page.data.nextCursor; pages++
  if (!page.data.hasMore) break
} while (pages < 200)
const ids = all.map((i) => i.id)
log('1. full pull in pages of 2', { http: 200, pages, items: all.length, unique: new Set(ids).size, liveItems: all.filter((i) => !i.deletedAt).length, tombstones: all.filter((i) => i.deletedAt).length })
const start = cursor

// 2. Nothing changed -> empty page
const empty = await pull(start)
log('2. pull since last cursor, nothing changed', { items: empty.data.items.length, hasMore: empty.data.hasMore, cursorKept: empty.data.nextCursor === start })

// 3. Phone creates a comment (client UUID) -> appears with the client id
const clientId = randomUUID()
const created = (await push({ opType: 'create', entityId: clientId, baseVersion: null, payload: { customerId, body: 'pull check: created on phone' } })).data.results[0]
const p3 = await pull(start)
log('3. after phone create', { pushStatus: created.status, items: brief(p3.data.items), sameIdAsPhone: p3.data.items[0]?.id === clientId })

// 4. Phone edits it -> only the new state comes back
const edited = (await push({ opType: 'update', entityId: clientId, baseVersion: created.newVersion, payload: { body: 'pull check: edited' } })).data.results[0]
const p4 = await pull(p3.data.nextCursor)
log('4. after phone edit (since previous cursor)', { pushStatus: edited.status, items: brief(p4.data.items), version: p4.data.items[0]?.version, matchesPush: p4.data.items[0]?.version === edited.newVersion })

// 5. Someone deletes a comment in the OM panel/API (not via mobile_sync) -> tombstone
const web = await call('POST', '/api/customers/comments', { token, json: { entityId: customerId, body: 'pull check: made in the panel' } })
const p5a = await pull(p4.data.nextCursor)
await call('DELETE', `/api/customers/comments?id=${web.data.id}`, { token })
await new Promise((r) => setTimeout(r, 500))
const p5b = await pull(p5a.data.nextCursor)
log('5. comment added then deleted in the OM panel', { afterAdd: brief(p5a.data.items), afterDelete: brief(p5b.data.items), tombstoneForIt: p5b.data.items.some((i) => i.id === web.data.id && i.deletedAt) })

// 6. Phone deletes its comment -> tombstone with the phone's id
const del = (await push({ opType: 'delete', entityId: clientId, baseVersion: edited.newVersion })).data.results[0]
const p6 = await pull(p5b.data.nextCursor)
log('6. after phone delete', { pushStatus: del.status, items: brief(p6.data.items), tombstoneUsesPhoneId: p6.data.items.some((i) => i.id === clientId && i.deletedAt) })

// 6b. Author is the OM user id from the token (authorUserId, contract §2)
log('6b. author field on a pulled comment', { authorUserId: p3.data.items[0]?.authorUserId ?? null, hasAuthorName: 'authorName' in (p3.data.items[0] ?? {}) })

// 6c. Read-only customers (customers.customer): pull works, push is rejected
const customers = await call('GET', '/api/mobile_sync/pull?entityType=customers.customer&limit=3', { token })
const pushCustomer = await call('POST', '/api/mobile_sync/push', { token, json: { operations: [{ opId: randomUUID(), opType: 'update', entityType: 'customers.customer', entityId: customerId, baseVersion: null, payload: { displayName: 'x' } }] } })
log('6c. customers.customer', { pullHttp: customers.status, sample: customers.data.items?.map((c) => ({ id: c.id, displayName: c.displayName, kind: c.kind, deletedAt: c.deletedAt })), hasMore: customers.data.hasMore, pushResult: pushCustomer.data.results?.[0]?.error?.code })

// 7. Bad input
const badCursor = await pull('not-a-cursor')
const badType = await call('GET', '/api/mobile_sync/pull?entityType=sales.order', { token })
log('7. invalid cursor / unknown entityType', { badCursor: [badCursor.status, badCursor.data.error?.code], badType: [badType.status, badType.data.error?.code] })
