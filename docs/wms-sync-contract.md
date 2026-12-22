# Kontrakt synchronizacji WMS: aplikacja mobilna ↔ Open Mercato (`wms`)

Rozszerzenie `sync-contract.md` (repozytorium `M-P-IT-SOLUTIONS/open-mercato-poc-mobile`, `docs/`; koperta push/pull, idempotencja `opId`, wersje, konflikty, kursory, logowanie) o typy encji modułu `wms` Open Mercato. **Wszystko z `sync-contract.md` obowiązuje bez zmian**; ten dokument dodaje tylko typy encji (`entityType`), ich pola na drucie i akcje.

Źródło prawdy po stronie OM: `packages/core/src/modules/wms` (encje `data/entities.ts`, walidatory `data/validators.ts`, komendy `commands/*.ts`). Zapisy idą **wyłącznie przez komendy OM** (`commandBus`), nigdy bezpośrednio do tabel. Komendy same egzekwują uprawnienia (`wms.*`).

## 1. Zasady wspólne dla WMS

- Pola na drucie: camelCase. Liczby (ilości) to JSON `number` (OM trzyma `numeric` jako tekst, adapter konwertuje). Daty: ISO-8601 UTC. Brak wartości: `null`.
- Każdy rekord ma `id`, `version` (= `updated_at` w ISO-8601 UTC), `updatedAt`, `deletedAt` (patrz `sync-contract.md` §1, §4).
- `performedBy` / `assignedTo` (gdy brak w payloadzie) / `authorUserId` pochodzą z tokenu. Klient ich nie wysyła, a serwer je ignoruje w payloadzie (wyjątek: `assignedTo` w akcji `assign`).
- `tenantId` i `organizationId` wyłącznie z tokenu.
- Uprawnienia: trasy `/pull` i `/push` wymagają uwierzytelnienia i funkcji `mobile_sync.sync` (domyślnie superadmin, admin, employee oraz role WMS `operator` i `supervisor`). Każdy adapter deklaruje `features: { read, write }`; dla WMS to `wms.view`. **Uprawnienia akcji sprawdza sam adapter** (`ctx.authorize`), bo w OM 0.10 funkcje egzekwują tylko trasy HTTP, a nie komendy, które wywołujemy z `mobile_sync`. Brak uprawnienia daje `rejected` z `FORBIDDEN` (trwały błąd: klient oznacza operację jako `failed`, bez ponawiania):

| Akcja | Wymagane |
|---|---|
| pull dowolnego `wms.*` | `wms.view` (brak: `403 FORBIDDEN`) |
| `wms.putaway_task` `assign`, `cancel` | `wms.manage_putaway` (kierownik) |
| `wms.putaway_task` `start` | `wms.manage_putaway` albo (`wms.adjust_inventory` **i** zadanie przypisane do wywołującego) |
| `wms.putaway_task` `complete` | `wms.adjust_inventory`; komenda OM dodatkowo wpuszcza operatora tylko do zadań przypisanych jemu (kierownik: do każdego) |
| `wms.receiving_line` `receive` | `wms.receive_inventory` |
| `wms.asn` `close` | `wms.manage_asn` |
| `wms.stock_op` `move` / `adjust` | `wms.adjust_inventory` |
| `wms.stock_op` `cycle_count` | `wms.cycle_count` |
| `wms.stock_op` `receive` | `wms.receive_inventory` |
| pull `wms.task` | `wms_ops.execute` **albo** `wms_ops.view` (adapter ma `readAlternatives`) |
| `wms.task` `start` / `complete` / `report_exception` | `wms_ops.execute` (przypisany operator) albo `wms_ops.manage`; `complete` dodatkowo `wms.receive_inventory` (receiving, quality) lub `wms.adjust_inventory` (picking, packing, dispatch, transfer) |
| `wms.task` `assign` / `update` / `cancel` / `reopen` | `wms_ops.manage` |
| `wms.task` `approve` / `reject` | `wms_ops.approve` (`approve` dodatkowo cecha OM jak przy `complete`) |

- Operacje niewspierane dla typu (np. `create` zadania odkładania, `update` albo `delete` na `wms.stock_op`) dają `rejected` z `UNSUPPORTED_OP`. Odpowiedź na push do typu tylko do odczytu to `READ_ONLY_ENTITY` (jak dotychczas).

## 2. Typy tylko do pobierania (pull-only, `readOnly: true`)

Kolejność pobierania w kliencie (rodzice przed dziećmi): `wms.warehouse`, `wms.zone`, `wms.location`, `wms.sku`, `wms.lot`, `wms.balance`, `wms.reservation`, `wms.asn`, `wms.receiving_line`, `wms.putaway_task`, `wms.movement`.

| `entityType` | Tabela OM | Pola biznesowe (wire) |
|---|---|---|
| `wms.warehouse` | `wms_warehouses` | `code`, `name`, `isActive`, `isPrimary`, `addressLine1`, `city`, `postalCode`, `country`, `timezone` |
| `wms.zone` | `wms_warehouse_zones` | `warehouseId`, `code`, `name`, `priority` |
| `wms.location` | `wms_warehouse_locations` | `warehouseId`, `code`, `type` (`zone` `aisle` `rack` `bin` `slot` `dock` `staging`), `parentId`, `isActive`, `capacityUnits`, `capacityWeight` |
| `wms.sku` | `catalog_product_variants` + `catalog_products` + `wms_product_inventory_profiles` | `productId`, `sku`, `name` (nazwa wariantu, a gdy pusta tytuł produktu), `barcode`, `isActive`, **profil magazynowy** (gdy istnieje, wpis wariantu ma pierwszeństwo przed wpisem produktu): `defaultUom`, `trackLot`, `trackSerial`, `trackExpiration`, `defaultStrategy` (`fifo` `lifo` `fefo`), `reorderPoint`, `safetyStock`. Bez profilu: `defaultUom = null`, flagi `false`, `defaultStrategy = null`, progi `0`. `id` = id wariantu (`catalogVariantId` w innych typach). Zmiana czasu = największy z `updated_at` wariantu, produktu i profilu. |
| `wms.lot` | `wms_inventory_lots` | `catalogVariantId`, `sku`, `lotNumber`, `batchNumber`, `manufacturedAt`, `bestBeforeAt`, `expiresAt`, `status` (`available` `hold` `quarantine` `expired`) |
| `wms.balance` | `wms_inventory_balances` | `warehouseId`, `locationId`, `catalogVariantId`, `lotId`, `serialNumber`, `quantityOnHand`, `quantityReserved`, `quantityAllocated`, `quantityAvailable` |
| `wms.reservation` | `wms_inventory_reservations` | `warehouseId`, `catalogVariantId`, `lotId`, `serialNumber`, `quantity`, `sourceType` (`order` `transfer` `manual`), `sourceId`, `expiresAt`, `status` (`active` `released` `fulfilled`) |
| `wms.movement` | `wms_inventory_movements` | `warehouseId`, `locationFromId`, `locationToId`, `catalogVariantId`, `lotId`, `serialNumber`, `quantity`, `type` (`receipt` `putaway` `pick` `pack` `ship` `adjust` `transfer` `cycle_count` `return_receive`), `referenceType`, `referenceId`, `performedBy`, `performedAt`, `receivedAt`, `reason`, `reasonCode` |

Usunięcia: gdzie OM ma `deleted_at`, adapter zwraca rekord z `deletedAt` (tak jak `customers.customer`). Tabele bez miękkiego usuwania (`wms_inventory_balances`) nie generują usunięć. Gdy `deleted_at` istnieje, `version` pozostaje `updated_at`, a czas zmiany do kursora to `greatest(updated_at, deleted_at)`.

## 3. Typy z zapisem (push)

Encje WMS to w większości **stany operacyjne zmieniane komendami**, a nie formularze. Dlatego `update` niesie w `payload` pole `action` (nazwa komendy), a reszta payloadu to parametry komendy. `baseVersion` jest sprawdzane jak zawsze (`updated_at` rekordu). Serwer wykonuje akcję komendą OM i zwraca nowy rekord.

**Klient nie scala takich operacji** (każda akcja to osobna operacja w kolejce, w kolejności FIFO; po sukcesie kolejna dostaje `baseVersion = newVersion`).

### 3.1 `wms.putaway_task` (pull + push)

Pola biznesowe (pull): `warehouseId`, `sourceLocationId`, `targetLocationId`, `catalogVariantId`, `lotId`, `serialNumber`, `quantity`, `status` (`open` `in_progress` `done` `cancelled`), `assignedTo`, `priority`, `createdAt`, oraz **wynik wykonania**: `resultMovementId` (id ruchu `putaway` zaksięgowanego przez `complete`, inaczej `null`) i `completedAt` (czas tego ruchu). Pola wyniku wypełniają się po `complete` i po synchronizacji trafiają do telefonu i do panelu.

| `action` | Parametry payloadu | Komenda OM | Wymagane uprawnienie |
|---|---|---|---|
| `assign` | `assignedTo?` (brak = zalogowany użytkownik) | `wms.putaway-tasks.assign` | `wms.manage_putaway` (operator: `FORBIDDEN`) |
| `start` | — | `wms.putaway-tasks.start` | `wms.manage_putaway` albo przypisany operator z `wms.adjust_inventory` |
| `complete` | `confirmedQuantity`, `targetLocationId`, `lotId?`, `reason?`, `performedAt?` | `wms.putaway-tasks.complete` | `wms.adjust_inventory` |
| `cancel` | — | `wms.putaway-tasks.cancel` | `wms.manage_putaway` |

Błędy: `409 invalid_putaway_state`, `409 putaway_complete_quantity_conflict`, `409 insufficient_stock` → patrz §4. `create` i `delete` zadań z telefonu: **nie** (`REJECTED` `UNSUPPORTED_OP`); zadania powstają na serwerze przy przyjęciu.

### 3.2 `wms.receiving_line` (pull + push)

Pola biznesowe (pull): `asnId`, `catalogVariantId`, `expectedQty`, `receivedQty`, `lotNumber`, `serialNumbers` (lista tekstów lub `null`), `qcStatus` (`pending` `passed` `failed`), `targetStagingLocationId`, `rejectionReason`.

| `action` | Parametry payloadu | Komenda OM | Wymagane uprawnienie |
|---|---|---|---|
| `receive` | `receivedQty` (ilość tej operacji, > 0), `targetReceivedQty` (**bezwzględna** docelowa suma po tej operacji, wymagana), `qcStatus` (`passed` / `failed`), `targetStagingLocationId?`, `lotId?`, `lotNumber?`, `serialNumbers?`, `rejectionReason?`, `receivedAt?` | `wms.asns.receive-line` (`asnId` z rekordu linii; `idempotencyKey` = `opId`; `performedBy` z tokenu) | `wms.receive_inventory` |

`targetReceivedQty` czyni ponowienie bezpiecznym (OM zastosuje różnicę tylko raz). Klient wylicza je jako `receivedQty` linii + ilość operacji i, gdy w kolejce jest już wcześniejsze przyjęcie tej linii, jako sumę z kolejki.

### 3.3 `wms.asn` (pull + push)

Pola biznesowe (pull): `warehouseId`, `vendorId`, `status` (`draft` `in_transit` `received` `closed`, ewentualnie inne wartości OM przekazywane bez zmian), `expectedAt`, `referenceNumber`, `notes`.

| `action` | Parametry payloadu | Komenda OM | Wymagane uprawnienie |
|---|---|---|---|
| `close` | `closeWhenShort?` (bool) | `wms.asns.close` | `wms.manage_asn` |

Tworzenie i edycja ASN: tylko panel webowy (nie z telefonu).

**Odchylenie od ogólnej zasady wersji:** dla akcji `close` serwer **nie porównuje `baseVersion`**. Przyjęcia linii podbijają `updated_at` ASN (zmiana statusu), więc zamknięcie zakolejkowane po przyjęciach offline zawsze wyglądałoby na nieaktualne. Komenda `wms.asns.close` jest idempotentna i sama sprawdza stan. Gdy ASN jest już zamknięty, wynik to `applied`. Gdy nie da się go zamknąć (`invalid_receipt_state`, np. brakuje ilości i brak `closeWhenShort`), wynik to `conflict` / `STATE_CONFLICT`. Przyjęcie linii na zamkniętym ASN daje także `conflict` / `STATE_CONFLICT` (`invalid_receipt_state`).

### 3.4 `wms.stock_op` (tylko push, `create`)

Jednorazowa operacja magazynowa. **`entityId` (UUID klienta) = `referenceId` operacji w OM**, co daje idempotencję także na poziomie biznesowym. Rekord jest niezmienny: `update`/`delete` → `rejected` `UNSUPPORTED_OP`. `pull` tego typu zwraca zawsze pustą stronę.

Payload `create`: `kind` + parametry.

| `kind` | Parametry (wire) | Komenda OM | Uprawnienie |
|---|---|---|---|
| `move` | `warehouseId`, `fromLocationId`, `toLocationId`, `catalogVariantId`, `lotId?`, `serialNumber?`, `quantity`, `reason`, `reasonCode?`, `movementType?` (domyślnie `transfer`) | `wms.inventory.move` | `wms.adjust_inventory` |
| `adjust` | `warehouseId`, `locationId`, `catalogVariantId`, `lotId?`, `serialNumber?`, `delta` (≠ 0), `reason`, `reasonCode?` | `wms.inventory.adjust` | `wms.adjust_inventory` |
| `cycle_count` | `warehouseId`, `locationId`, `catalogVariantId`, `lotId?`, `serialNumber?`, `countedQuantity` (≥ 0), `autoAdjust?` (domyślnie `true`), `reason` | `wms.inventory.cycleCount` | `wms.cycle_count` |
| `receive` | `warehouseId`, `locationId`, `catalogVariantId`, `lotId?`, `lotNumber?`, `serialNumber?`, `quantity`, `referenceType?` (domyślnie `manual`), `reason?`, `reasonCode?`, `receivedAt?` | `wms.inventory.receive` | `wms.receive_inventory` |

Ponowne wysłanie `create` z tym samym `entityId`, ale **nowym `opId`** (klient nie dostał odpowiedzi i zgubił `opId`) daje `conflict` / `VERSION_CONFLICT` z `serverRecord` = zapisana operacja. Klient powinien to potraktować jak sukces (wybrać „weź z serwera”); stan magazynu nie zostaje zmieniony drugi raz. Ten sam `opId` zwraca zapisany wynik z `replayed: true`.

Serwer uzupełnia `performedBy` (token), `referenceId` (= `entityId`), `referenceType` (`manual`, gdy brak), `performedAt` (= `clientTimestamp` operacji, gdy brak; nie później niż teraz).

Rekord zwracany w `record` (i przechowywany w `mobile_sync_stock_ops`): `id` (= `entityId`), `version`/`updatedAt` (czas zapisu), `deletedAt: null`, `kind`, `movementIds` (lista UUID powstałych ruchów, może być pusta, np. inwentaryzacja bez różnicy), `varianceQty` (tylko `cycle_count`, może być `null`).

### 3.5 `wms.task` (pull + push `update`): uniwersalne zadania magazynowe

Zadania typów receiving, quality, picking, packing, dispatch i transfer z modułu `wms_ops` (tabela `wms_ops_tasks`; `putaway` zostaje w `wms.putaway_task`). Pełny model (statusy, plan `payload`, wynik `result`, zatwierdzenia, podpisy): [`wms-tasks-contract.md`](wms-tasks-contract.md). Wszystkie akcje to komendy OM `wms_ops.tasks.*`, te same, które woła panel web, więc reguły (kto co może, cztery oczy, atomowość skutków w magazynie) są zapisane w jednym miejscu: w komendach.

**Pull**: kierownik (`wms_ops.manage`) dostaje wszystkie niepominięte zadania organizacji, operator tylko zadania przypisane do siebie (i jeszcze raz zadanie właśnie przekazane komuś innemu, z nowym `assignedTo`; `wms-tasks-contract.md` §11.7 d). Pola: `taskType`, `status` (`open` `in_progress` `awaiting_approval` `blocked` `done` `cancelled`), `priority` (mniejsza liczba = pilniejsze), `reference`, `warehouseId`, `assignedTo`, `sourceType`, `sourceId`, `sourceRef`, `parentTaskId`, `payload`, `result` (bez `strokes` podpisów: zostaje `role`, `name`, `signedAt`, `refused`), `exception`, `approval`, `performedBy`, `createdAt`, `startedAt`, `completedAt`. `result.effects[]` to zapisane skutki w OM (`effectKey`, `kind`, `movementId`), `result.effectsState` to `pending` / `applied` / `failed`. `version` = `updated_at`.

**Push**: tylko `update` (`create` i `delete` dają `UNSUPPORTED_OP`), `payload.action`:

| `action` | dodatkowe pola payloadu | `baseVersion` | uwagi |
|---|---|---|---|
| `start` | – | nie sprawdzany | `in_progress`; powtórka na zadaniu już rozpoczętym to sukces |
| `complete` | `result` (kształt wg typu, kontrakt zadań §4) | nie sprawdzany | `done` albo `awaiting_approval` (rozbieżność); powtórne `complete` na `done` zwraca ten sam wynik bez nowych ruchów |
| `report_exception` | `code`, `message?`, `lineKey?` | nie sprawdzany | `blocked` |
| `assign` | `assignedTo` (albo `null`), `priority?` | sprawdzany | kierownik |
| `update` | `priority?` i pola planu dozwolone dla typu | sprawdzany | kierownik |
| `cancel`, `reopen` | `comment?` (`reopen`: `unassign?`) | sprawdzany | kierownik |
| `approve` | `comment?`, `disposition?` | sprawdzany | zatwierdzający ≠ wykonawca |
| `reject` | `comment` (wymagany) | sprawdzany | wraca do `in_progress` |

Operator może wykonywać (`start`, `complete`, `report_exception`) tylko zadania przypisane do niego; cudze lub nieprzypisane dają `conflict` / `STATE_CONFLICT` (`task_not_assigned_to_you`). Błędy walidacji wyniku (zła linia, ilość ponad plan, zły SSCC, powtórzony SSCC, podpis poza zakresem) to `rejected` / `VALIDATION_ERROR` lub `BUSINESS_RULE` (`sscc_not_unique`, `insufficient_stock`, `four_eyes_required`); zadanie anulowane lub zmienione w czasie pracy offline to `conflict` / `STATE_CONFLICT` (`invalid_task_state`) z aktualnym `serverRecord`.

Konsekwencje dla klienta: `complete` ze statusem `awaiting_approval` jest sukcesem (zadanie czeka na kierownika, skutków w magazynie jeszcze nie ma); po `reject` zadanie wraca do operatora z `approval.decision = rejected` i `approval.comment`; nowe zadania (follow-up: quality po receiving, packing po picking) pojawiają się w pull jako nieprzypisane.

## 4. Mapowanie błędów komend OM

| Błąd OM | `status` / `error.code` | Reakcja klienta |
|---|---|---|
| zod / `400`, `422` (np. `invalid_location`, `inactive_location`, `duplicate_serial`) | `rejected` / `VALIDATION_ERROR` (`details.body.error` = kod OM) | operacja `failed`, użytkownik poprawia lub odrzuca |
| `403` | `rejected` / `FORBIDDEN` | `failed` |
| `404` | `conflict` / `VERSION_CONFLICT`, `serverRecord: null` | konflikt |
| `409` `invalid_putaway_state`, `invalid_receipt_state`, `putaway_complete_quantity_conflict`, `invalid_task_state`, `task_not_assigned_to_you` | `conflict` / `STATE_CONFLICT` + `serverRecord` (aktualny stan) | konflikt (zadanie przejął ktoś inny, linia już przyjęta, ASN zamknięty) |
| `409` pozostałe (np. `insufficient_stock`, `asn_has_open_putaway`) | `rejected` / `BUSINESS_RULE` (`message` = kod OM) | `failed` |

## 5. Klient: zasady offline

- Lokalna baza (Drift) jest źródłem prawdy dla UI. Rekordy `pull` są buforem tylko do odczytu, a stany ze zmianami (`wms.putaway_task`, `wms.receiving_line`, `wms.asn`) dostają lokalnie zmianę optymistyczną i status synchronizacji (`pending` / `error` / `conflict` / `synced`).
- **Zapasy nie są zmieniane lokalnie.** Dostępność w UI to `wms.balance` (stan z serwera) plus nakładka z oczekujących operacji `wms.stock_op` (patrz `StockOverlay` w aplikacji). Odrzucona operacja znika z nakładki, a stan wraca do serwerowego bez dodatkowego pobierania.
- Skanowanie kodów (lokalizacja, partia, SKU) rozwiązuje się **lokalnie** po buforze (`wms.location.code`, `wms.lot.lotNumber`, `wms.sku.barcode`/`sku`), zamiast endpointów `scan/*`.
- Kiedy synchronizować: start aplikacji, powrót łączności, po każdej zmianie lokalnej (z krótkim debounce), pull-to-refresh, ręcznie (pasek stanu), cyklicznie co kilka minut przy otwartej aplikacji, przy powrocie z tła.
