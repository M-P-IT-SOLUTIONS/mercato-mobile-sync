# mercato-mobile-sync

Open Mercato module (`mobile_sync`) for offline-first mobile apps: the phone keeps a local copy of the data, queues changes while offline and syncs them when it is back online.

- `POST /api/mobile_sync/push`: apply a batch of queued client operations (create / update / delete). Idempotent per `opId`, version-checked, with a per-record lock, so a retry never duplicates and two concurrent edits give one `applied` and one `conflict` instead of a silently lost change.
- `GET /api/mobile_sync/pull?entityType=&since=&limit=`: records changed after an opaque cursor, including deletions (tombstones), with the ids the phone assigned.
- Entity types are adapters. Built in: `customers.comment` (push + pull), `customers.customer` (read only) and the **WMS** types of the Open Mercato `wms` module (below).

### WMS entity types (used by the `wms_mobile` app)

| Type | Direction | Notes |
|---|---|---|
| `wms.warehouse` `wms.zone` `wms.location` `wms.sku` `wms.lot` `wms.balance` `wms.reservation` `wms.movement` | pull only | reference data and stock levels |
| `wms.putaway_task` | pull + push `update` | `payload.action`: `assign` `start` `complete` `cancel` |
| `wms.receiving_line` | pull + push `update` | action `receive` with an absolute `targetReceivedQty` (safe retries) |
| `wms.asn` | pull + push `update` | action `close` (skips the `baseVersion` check; idempotent) |
| `wms.task` | pull + push `update` | universal warehouse tasks of the `wms_ops` module (receiving, quality, picking, packing, dispatch, transfer); `payload.action`: `start` `complete` `report_exception` (operator) and `assign` `update` `cancel` `reopen` `approve` `reject` (manager). Needs the `wms_ops` module; see [`docs/wms-sync-contract.md`](docs/wms-sync-contract.md) §3.5 |
| `wms.stock_op` | push `create` only | `kind`: `move` `adjust` `cycle_count` `receive`; `entityId` becomes the OM `referenceId` |

These types are **commands**, not forms: every write goes through an Open Mercato command, and the client must not coalesce operations. Command errors are mapped to contract results (`409` state changes → `conflict` / `STATE_CONFLICT`, other `409` → `BUSINESS_RULE`, validation → `VALIDATION_ERROR`, unsupported operation → `UNSUPPORTED_OP`). `wms.view` is required to pull. For writes the **adapters check the feature of each action themselves** (OM 0.10 enforces features on its HTTP routes only, not inside commands): `assign`/`cancel` of a putaway task need `wms.manage_putaway`, `start` is also open to the assigned operator (`wms.adjust_inventory`), `complete` needs `wms.adjust_inventory`, receiving `wms.receive_inventory`, closing an ASN `wms.manage_asn`, stock operations `wms.adjust_inventory` / `wms.cycle_count` / `wms.receive_inventory`. A putaway task also exposes its result (`resultMovementId`, `completedAt`). The roles seeded by `wms` (`operator`, `supervisor`) get `mobile_sync.sync` from this module's `setup.ts`. Full wire contract: [`docs/wms-sync-contract.md`](docs/wms-sync-contract.md). The `wms` module has to be enabled in the app.

Status: **private proof of concept**, not published to npm yet. The repository already has the dedicated module layout of [`create-mercato-module`](https://github.com/open-mercato/create-mercato-module) (`package.json` with `mercatoModule`, source in `src/modules/mobile_sync`), so it can be published later with `npx create-mercato-module publish mobile_sync`. `"private": true` in `package.json` prevents an accidental `npm publish` until then.

## Use it in an Open Mercato app

From the app folder (needs `gh auth login` with access to this private repository):

```bash
npx create-mercato-module link M-P-IT-SOLUTIONS/mercato-mobile-sync
yarn db:migrate
yarn mercato auth sync-role-acls   # grants mobile_sync.sync to existing roles
```

Restart `yarn dev` afterwards. `link` keeps an independent checkout of this repository under `.mercato/module-repos/` and links `src/modules/mobile_sync` to it, so edits in the app are commits in this repository.

Without the tool: copy `src/modules/mobile_sync` into the app's `src/modules/`, add `{ id: 'mobile_sync', from: '@app' }` to `src/modules.ts`, then `yarn generate`, `yarn db:migrate`, `yarn mercato auth sync-role-acls`.

## Permissions

| Feature | Default roles | Needed for |
|---|---|---|
| `mobile_sync.sync` | superadmin, admin, employee | both routes |

Each entity type additionally needs its adapter's OM features: `customers.comment` reads with `customers.activities.view` and writes with `customers.activities.manage`; `customers.customer` reads with `customers.people.view` and `customers.companies.view`; every `wms.*` type needs `wms.view` (the commands check the rest), except `wms.task`, which is pulled with `wms_ops.execute` or `wms_ops.view` (adapter field `readAlternatives`: other feature sets that also allow reading) and whose actions are checked by the `wms_ops.tasks.*` commands. A missing write feature rejects that operation with `FORBIDDEN`; a missing read feature answers the pull with `403 FORBIDDEN`.

## Add an entity type

Implement `MobileSyncAdapter` (`lib/types.ts`: `entityType`, `readOnly`, `features`, `load`, `create`, `update`, `delete`, `pullChanges`) and register it:

```ts
import { registerMobileSyncAdapter } from '<path to mobile_sync>/lib/registry'
registerMobileSyncAdapter(myAdapter)
```

The core handles idempotency, id mapping, locking, version checks, cursors and deletions. Adapters write only through Open Mercato commands.

## Tables

`mobile_sync_operations` (opId registry), `mobile_sync_id_map` (client id ↔ OM id), `mobile_sync_tombstones` (deletions for pull) and `mobile_sync_stock_ops` (`wms.stock_op` registry: one OM stock movement per client record). Migrations are in `src/modules/mobile_sync/migrations`.

## Live checks

`test/live/*.mjs` run against a local app with demo data (`admin@acme.com`, Node 24):

```bash
node test/live/mobile-sync-push-check.mjs http://localhost:3000
node test/live/mobile-sync-pull-check.mjs http://localhost:3000
node test/live/mobile-sync-wms-check.mjs http://localhost:3000   # 89 assertions; seeds its own MSYNC warehouse
node test/live/wms-tasks-check.mjs http://localhost:3000         # 178 assertions: every task type end to end (needs the wms_ops module), seeds MSYNC-TASKS
node test/live/seed-sprint2-demo.mjs http://localhost:3000       # demo tasks of every flow for the phone (warehouse DEMO)
```

## Known limitations

- The opId record and the Open Mercato write are two transactions. Once the comment commands expose their transaction ([open-mercato/open-mercato#12200](https://github.com/open-mercato/open-mercato/pull/12200)), the record can be written through `beforeTransactionalWrite` in the same one.
- Adapter reads use SQL without field decryption; tenant data encryption must be off for these entities.
- Deletions made before the module was installed have no tombstones.
- The WMS command adapters write their result in a separate transaction from the OM command; retries are protected by the `opId` registry and by the commands' own idempotency keys.
- `wms.movement` is pulled in full (no time window yet).

Wire contract and design notes: `docs/wms-sync-contract.md` (here), `docs/sync-contract.md` and `docs/research-open-mercato.md` in the PoC repository (`M-P-IT-SOLUTIONS/open-mercato-poc-mobile`).
