# Uniwersalne zadania magazynowe (Sprint II) – kontrakt

Wspólny dokument dla trzech części: moduł OM `wms_ops` (backend + panel web, repo `mercato-wms-ops`),
adapter `wms.task` w `mobile_sync` (repo `mercato-mobile-sync`) i aplikacja Flutter (`wms_mobile`).
Zmiany kontraktu tylko po uzgodnieniu (zmienia się ten plik, nie „po cichu” jedna ze stron).

Zakres: **receiving, quality, putaway, picking, packing, dispatch, transfer** (przesunięcie towaru lub palety).
`putaway` zostaje na istniejących tabelach OM (`wms_putaway_tasks`, Sprint I) i jest tylko wystawiony w ogólnej liście;
pozostałe typy to nowy, ogólny mechanizm zadań.

Ograniczenia zadane przez specyfikację: realne API/komendy OM (bez mocków), ponowne potwierdzenie nie może
dublować ruchu, operator i kierownik działają w ramach uprawnień, nowy typ zadania ma być dodawany bez
kopiowania logiki, unikamy nieodwracalnych decyzji modelu przed dokumentacją od Marcina (dlatego paczki,
dokumenty i podpisy żyją w JSON-ie wyniku zadania, a nie w osobnych tabelach).

## 1. Model danych (moduł `wms_ops`, nowe tabele, migracja addytywna)

### `wms_ops_tasks`
| kolumna | typ | opis |
|---|---|---|
| `id` | uuid pk | |
| `tenant_id`, `organization_id` | uuid | zakres jak w OM |
| `task_type` | text | `receiving` `quality` `picking` `packing` `dispatch` `transfer` |
| `status` | text | patrz §2 |
| `priority` | int, domyślnie 5 | **mniejsza liczba = pilniejsze** (jak w Sprincie I; w aplikacji sortowane rosnąco) |
| `reference` | text | numer czytelny dla człowieka, np. `PICK-20261222-0007`, unikalny w organizacji |
| `warehouse_id` | uuid | |
| `assigned_to` | uuid null | użytkownik OM |
| `assigned_at` | timestamptz null | |
| `created_by` | uuid | |
| `source_type` | text null | `asn` `sales_order` `task` `manual` |
| `source_id` | uuid null | id ASN / zamówienia / zadania nadrzędnego |
| `source_ref` | text null | numer widoczny dla ludzi (numer awizo, numer zamówienia) |
| `parent_task_id` | uuid null | łańcuch: receiving → quality, picking → packing, packing → dispatch |
| `payload` | jsonb | plan zadania, kształt zależny od typu (§4) |
| `result` | jsonb null | wynik wykonania wysłany przez operatora + zapisane skutki (`effects`) (§4) |
| `exception` | jsonb null | ostatni zgłoszony problem (§5) |
| `approval` | jsonb null | wymagana/podjęta decyzja kierownika (§6) |
| `performed_by` | uuid null | kto wykonał (operator, który wysłał `complete`) |
| `started_at`, `completed_at`, `cancelled_at` | timestamptz null | |
| `created_at`, `updated_at`, `deleted_at` | timestamptz | `updated_at` = `version` w synchronizacji |

Indeksy: `(organization_id, status)`, `(organization_id, assigned_to, status)`, `(organization_id, task_type)`, unikalny `(organization_id, reference)`.

### `wms_ops_task_events` (historia czynności, tylko dopisywanie)
`id`, `tenant_id`, `organization_id`, `task_id`, `event_type`, `actor_id`, `at`, `data` jsonb.
`event_type`: `created` `assigned` `updated` `started` `exception_reported` `completed` `approval_requested`
`approved` `rejected` `reopened` `cancelled` `effects_applied` `follow_up_created`.

## 2. Statusy i przejścia

```
open ──assign/start──▶ in_progress ──complete──▶ done
  │                        │  │
  │                        │  └─complete z rozbieżnością─▶ awaiting_approval ──approve──▶ done (skutki w OM po zatwierdzeniu)
  │                        │                                   └─reject──▶ in_progress (operator poprawia)
  │                        └─report_exception─▶ blocked ──reopen──▶ open     (kierownik)
  └──────────────cancel (kierownik, z open/in_progress/blocked/awaiting_approval)──▶ cancelled
```
* „Wymaga interwencji” = `awaiting_approval` lub `blocked` (filtr `attention=true` w liście web).
* `done` i `cancelled` są końcowe. Powtórne `complete` na `done` zwraca ten sam wynik bez nowych ruchów.
* `start` na zadaniu już `in_progress` tego samego użytkownika jest operacją pustą (sukces).

## 3. Akcje (komendy OM `wms_ops.tasks.*`, jedno źródło logiki dla web i telefonu)

| akcja | kto | cechy | wejście | efekt |
|---|---|---|---|---|
| `create` | kierownik | `wms_ops.create` | `taskType`, `warehouseId`, pola planu (§4), `assignedTo?`, `priority?` | nowy `open`; zdarzenie `created` |
| `assign` | kierownik | `wms_ops.manage` | `assignedTo`, `priority?` | ustawia operatora (i priorytet) |
| `update` | kierownik | `wms_ops.manage` | `priority?`, pola planu dozwolone dla `open` | |
| `start` | przypisany operator lub kierownik | `wms_ops.execute` (operator) / `wms_ops.manage` | – | `in_progress`, `started_at` |
| `report_exception` | przypisany operator | `wms_ops.execute` | `code`, `message?`, `lineKey?` | `blocked`, `exception` |
| `complete` | przypisany operator (lub kierownik) | `wms_ops.execute` | `result` (§4) | walidacja względem planu → `done` lub `awaiting_approval` |
| `approve` | kierownik, **inny niż wykonawca** | `wms_ops.approve` | `comment?`, `disposition?` | `done` + zapis skutków w OM |
| `reject` | kierownik | `wms_ops.approve` | `comment` (wymagany) | `in_progress` |
| `reopen` | kierownik | `wms_ops.manage` | `comment?`, `unassign?` | `blocked` → `open` |
| `cancel` | kierownik | `wms_ops.manage` | `comment?` | `cancelled` |

Reguły ponad cechami (egzekwowane w komendach, bo OM 0.10 nie sprawdza cech w komendach):
* operator może `start`/`complete`/`report_exception` tylko zadanie przypisane do siebie;
* `approve`: `actor != performed_by` (zasada czterech oczu), chyba że ustawiono `WMS_OPS_ALLOW_SELF_APPROVE=true` (tylko dev);
* skutki w OM (ruchy magazynowe) są nakładane **raz**: najpierw atomowa zmiana stanu zadania (`UPDATE … WHERE status IN (…)`),
  potem każdy skutek ma deterministyczny klucz (`effectKey = taskId:lineKey:kind`) zapisywany w `result.effects[]`;
  ponowienie pomija skutki już zapisane i sprawdza istniejący ruch po `metadata.wmsOpsTaskId + effectKey`;
* wykonawcą ruchów (`performedBy`) jest operator, który wysłał `complete`, także gdy zatwierdza kierownik.
* **Decyzja backendu:** `referenceId` ruchu to **nie** `taskId`, tylko deterministyczny UUID z `effectKey` (patrz §11.1): idempotencja ruchów w OM jest po (typ, magazyn, lokalizacje, wariant, partia, ilość, `referenceId`), więc jeden `taskId` zlałby w jeden ruch dwie linie o tym samym wariancie i ilości.

Efekty następcze (domyślnie włączone, `payload.autoFollowUp=false` wyłącza): `receiving` zakończone → zadanie `quality`
(nieprzypisane, to samo awizo); `picking` zakończone → zadanie `packing`. Zdarzenie `follow_up_created`.
`dispatch` kierownik tworzy z kreatora, wskazując gotowe paczki (§4).

## 4. Typy zadań – `payload` (plan) i `result` (wykonanie)

Wspólna linia: `{ key: string, variantId: uuid, sku?: string, quantity: number, lotId?: uuid, fromLocationId?: uuid, toLocationId?: uuid }`
(`key` stabilny w obrębie zadania, np. `l1`). Etykiety (SKU, kod lokalizacji, e-mail) doklejane po stronie web przez `/api/wms_ops/labels`;
w `payload` zapisujemy też `sku`/`locationCode` jako kopie do wyświetlania offline w aplikacji.

Wspólne pola `result`: `performedAt` (ISO), `notes?`, `effects[]` (ustawia serwer: `{effectKey, kind, movementId?, at}`),
`signatures[]` (§7), `exceptions[]` (rozbieżności zgłoszone w trakcie, `{lineKey?, type, expected?, actual?, reasonCode, note?}`).

### receiving – odbiór dostawy z transportu
* `payload`: `{ asnId, stagingLocationId, dockLocationId?, carrier?, expectedVehiclePlate?, expectedPallets?, requireDriverSignature (true), autoFollowUp }`
* operator: sprawdza plombę, spisuje dane transportu, liczy palety/kolie, zapisuje uwagi, zbiera podpisy
* `result`: `{ transport: { driverName, vehiclePlate, trailerPlate?, sealNumber?, sealIntact: bool, documentNumber }, palletsCount?, remarks?: [{code: 'damage'|'shortage'|'overage'|'other', text}], signatures: [{role:'driver'}, {role:'receiver'}] }`
* wymagany podpis `receiver` (zalogowany operator) i `driver` (lub `refused: true` z powodem → `awaiting_approval`)
* zatwierdzenie kierownika wymagane gdy: `remarks` zawiera `damage`, plomba naruszona, kierowca odmówił podpisu
* skutki w OM: brak ruchów (dokument odbioru + dane transportu), zdarzenie w historii; następnie zadanie `quality`

### quality – kontrola przyjęcia (skan i porównanie z awizo)
* `payload`: `{ asnId, stagingLocationId, quarantineLocationId?, lines: [{key, receivingLineId, variantId, sku?, quantity /*oczekiwana*/, lotId?}], autoFollowUp }`
* operator: skanuje produkty, wpisuje policzoną ilość per linia, ocenia jakość (`passed` / `failed` + powód), może dodać pozycję spoza awizo (`extras`)
* `result`: `{ lines: [{key, countedQty, acceptedQty, rejectedQty, qcStatus: 'passed'|'failed', rejectionReason?}], extras?: [{variantId?, barcode?, quantity, note?}] }`
* rozbieżność (`countedQty != quantity`, `failed`, `extras`) ⇒ `awaiting_approval` z `approval.reason = 'discrepancy'`; kierownik wybiera `disposition`: `accept_actual` (przyjmij faktyczne ilości) lub `reject` (wróć do operatora)
* skutki w OM (po zatwierdzeniu albo od razu, gdy brak rozbieżności): `wms.asns.receive-line` per linia z `receivedQty = acceptedQty`, `qcStatus`, `targetStagingLocationId = stagingLocationId` (OM sam tworzy zadania putaway); `rejectedQty` zapisane jako `qcStatus=failed` z powodem
* ponowne potwierdzenie: `idempotencyKey` = `effectKey` (taskId:lineKey:receive)

### putaway – odkładanie (Sprint I, bez zmian)
* tabela OM `wms_putaway_tasks`; w ogólnej liście jako `taskType = 'putaway'`; akcje `assign`/`update`/`cancel` kierownika
  przechodzą do komend `wms.putaway-tasks.*`; wykonanie w aplikacji bez zmian (`wms.putaway_task`)
* kreator tworzy je przez `wms.putaway-tasks.create-from-balance` (wymaga `targetLocationId` w OM 0.10.1)

### picking – zbieranie
* `payload`: `{ salesOrderId?, salesOrderNumber?, pickToLocationId /*strefa pakowania/staging*/, lines: [{key, variantId, sku?, quantity, fromLocationId, lotId?}], shortPick: 'approval', autoFollowUp }`
* operator: dla każdej linii skanuje lokalizację, produkt, potwierdza ilość; niedobór ⇒ powód (`missing_stock`, `damaged`, `other`)
* `result`: `{ lines: [{key, pickedQty, fromLocationId /*faktyczna*/, shortReason?}] }`
* niedobór ⇒ `awaiting_approval` (`reason = 'short_pick'`), kierownik zatwierdza częściowe zebranie
* skutki w OM: `wms.inventory.move` `type: 'pick'` z `fromLocationId` do `pickToLocationId`, `referenceType: 'so'` (gdy jest zamówienie) lub `'manual'`, `referenceId = taskId`
* powiązanie z zamówieniem sprzedaży OM (jeśli architektura pozwala): kreator pobiera pozycje zamówienia; rezerwacja `wms.inventory.reserve`
  (`sourceType: 'order'`, `sourceId = salesOrderId`) przy tworzeniu zadania i zwolnienie niewykorzystanej części przy zakończeniu –
  tylko jeśli komendy OM 0.10.1 tego dokonują czysto; w przeciwnym razie zapisujemy samo odniesienie (`source_type='sales_order'`) i opisujemy ograniczenie

### packing – pakowanie w paczki
* `payload`: `{ pickingTaskId, packFromLocationId /*= pickToLocationId*/, outboundLocationId /*dok/staging wysyłkowy*/, lines: [{key, variantId, sku?, quantity}] }`
* operator: tworzy paczki, skanuje produkty do paczki, system nadaje/zapisuje **SSCC-18** (cyfra kontrolna GS1 mod 10), opcjonalnie waga i typ
* `result`: `{ packages: [{ packageId: uuid, sscc: string(18), type: 'carton'|'pallet'|'other', weightKg?: number, contents: [{key, variantId, quantity}] }] }`
* reguła: zawartość paczek = zebrane ilości (suma per `key` równa `quantity`), inaczej `awaiting_approval` (`reason='pack_mismatch'`)
* SSCC generuje klient (offline) w formacie `0` + 7 cyfr prefiksu firmy + 9 cyfr seryjnych + cyfra kontrolna; serwer sprawdza cyfrę kontrolną i unikalność w organizacji
* skutki w OM: `wms.inventory.move` `type: 'pack'` z `packFromLocationId` do `outboundLocationId`, `referenceId = taskId`

### dispatch – załadunek na ciężarówkę
* `payload`: `{ salesOrderId?, outboundLocationId, carrier?, expectedVehiclePlate?, expectedPackages: [{packageId, sscc, packingTaskId, summary?: [{variantId, sku?, quantity}]}], requireDriverSignature (true) }`
* operator: skanuje SSCC każdej paczki (check ładunku), wpisuje dane transportu i numer plomby, zbiera podpis kierowcy (+ opcjonalnie ładującego)
* `result`: `{ loaded: [packageId], missing: [packageId], transport: { carrier?, driverName, vehiclePlate, trailerPlate?, sealNumber, documentNumber /*WZ/CMR*/ }, checklist: { documentsHanded: bool }, signatures: [{role:'driver'}, {role:'loader'?}] }`
* `missing` niepuste, brak podpisu kierowcy (poza odmową z powodem) albo `documentsHanded=false` ⇒ `awaiting_approval` (`reason='partial_shipment'` / `'driver_refused'` / `'unsigned'`, patrz §11.7)
* skutki w OM: ruch typu `ship` z `outboundLocationId` dla zawartości **załadowanych** paczek (patrz §9 – sposób księgowania wyjścia towaru wybiera backend na podstawie kodu OM)

### transfer – przesunięcie wewnętrzne (towar lub cała paleta)
* `payload`: `{ unit: 'item'|'pallet', fromLocationId, toLocationId, palletCode?, lines: [{key, variantId, sku?, quantity, lotId?}], requireApproval (false) }`
* paleta = zestaw linii zdjęty z jednej lokalizacji i przeniesiony razem; `palletCode` to zeskanowany kod nośnika (nie encja OM – ograniczenie do czasu dokumentacji Marcina)
* operator: skanuje źródło, (kod palety), towar/ilość, cel; system weryfikuje zgodność z planem
* `result`: `{ lines: [{key, movedQty}], palletCode?, actualToLocationId? }`
* skutki w OM: `wms.inventory.move` `type: 'transfer'`, `referenceType: 'transfer'`, `referenceId = taskId`
* `requireApproval=true` ⇒ `awaiting_approval` po wykonaniu **przed** ruchem (np. z/do strefy kwarantanny)

## 5. Wyjątki (`report_exception`)
`code`: `missing_stock` (brak towaru), `wrong_location` (błędna lokalizacja), `damaged`, `cannot_complete` (niemożność wykonania), `other`.
`exception`: `{ code, message?, lineKey?, reportedBy, reportedAt }`. Status `blocked`. Kierownik: `reopen` (opcjonalnie zdejmuje przypisanie) lub `cancel`.

## 6. Zatwierdzenia (`approval`)
`approval: { required: true, reason, requestedAt, requestedBy, decision?: 'approved'|'rejected', decidedBy?, decidedAt?, comment?, disposition? }`.
Powody domyślne (konfiguracja w kodzie, `lib/approvals.ts`): `receiving`: `damage`, `seal_broken`, `driver_refused`; `quality`: `discrepancy`;
`picking`: `short_pick`; `packing`: `pack_mismatch`; `dispatch`: `partial_shipment`, `driver_refused`, `unsigned`; `transfer`: `restricted_zone`.
Zatwierdzający ≠ wykonawca. Każdy wpis: kto, kiedy, powód, komentarz (zdarzenia `approval_requested`, `approved`, `rejected`).
Źródła i uzasadnienie: `docs/wms-zgody-i-podpisy-research.md`.

## 7. Podpis odręczny
```
signature = { role: 'driver'|'receiver'|'loader', name: string, signedAt: ISO,
              strokes: [[[x,y], …], …],   // punkty całkowite, x 0–1000, y 0–400, maks. 40 kreskowań i 4000 punktów
              refused?: true, refusalReason?: string }   // odmowa: bez strokes, powód obowiązkowy
```
Bez bibliotek zewnętrznych: Flutter rysuje własnym widgetem (`CustomPainter`), web rysuje `<svg><path/></svg>`.
W odpowiedzi `pull` (telefon) pole `strokes` jest pomijane (zostaje `role`, `name`, `signedAt`, `refused`) – pełny podpis oddaje tylko API web.
Limit rozmiaru podpisu po serializacji: 64 KB.

## 8. API webowe (`wms_ops`, wszystkie wymagają `wms_ops.view` + cechy akcji)

| metoda | ścieżka | opis |
|---|---|---|
| GET | `/api/wms_ops/tasks` | wspólna lista (putaway + zadania ogólne), parametry: `type`, `status` (lista po przecinku), `assignedTo`, `attention=true`, `search` (reference/SKU), `page`, `pageSize`, `sortField`, `sortDir`. Wiersz: `{taskType, id, reference, status, priority, assignedTo, warehouseId, summary:{title, quantity?, from?, to?}, sourceRef?, attention, createdAt, updatedAt}` |
| GET | `/api/wms_ops/tasks/:type/:id` | szczegóły: `task` (jak wyżej + `payload`, `result`, `exception`, `approval`), `events[]`, `effects` (ruchy OM z etykietami), dla `putaway` jak w Sprincie I |
| POST | `/api/wms_ops/tasks` | kreator: tworzy zadanie dowolnego typu (putaway przez `create-from-balance`) |
| POST | `/api/wms_ops/tasks/:id/actions` | `{ action: 'assign'|'update'|'cancel'|'approve'|'reject'|'reopen', ... }` dla zadań ogólnych; dla putaway: `assign`/`update`/`cancel` |
| GET | `/api/wms_ops/lookups/asns` | awiza (`in_transit`, `received`) z liniami i statusem odbioru |
| GET | `/api/wms_ops/lookups/sales-orders` | zamówienia sprzedaży OM z pozycjami (wariant, ilość) i przypisanym magazynem |
| GET | `/api/wms_ops/lookups/locations` | lokalizacje magazynu (`warehouseId`, `type`, `search`) |
| GET | `/api/wms_ops/lookups/variants` | wyszukiwarka wariantów (SKU, nazwa) |
| GET | `/api/wms_ops/lookups/balances` | stany (`warehouseId`, `locationId`, `variantId`) do kreatora picking/transfer/putaway |
| GET | `/api/wms_ops/lookups/packages` | paczki z ukończonych zadań `packing` gotowe do `dispatch` (`warehouseId`, nieużyte w innym `dispatch`) |
| GET | `/api/wms_ops/operators`, `/labels` | jak w Sprincie I (`labels` rozszerzone o zadania: `taskIds`) |

Cechy: `wms_ops.view` (lista/szczegóły), `wms_ops.create` (kreator), `wms_ops.manage` (assign/update/cancel/reopen),
`wms_ops.approve` (approve/reject), `wms_ops.execute` (start/complete/report z telefonu).
Role (`setup.ts`): `admin`, `supervisor`: wszystkie; `operator`: `wms_ops.execute`. Istniejący tenant: `yarn mercato auth sync-role-acls`.

## 9. Synchronizacja z telefonem (`mobile_sync`, entityType `wms.task`)

Adapter w repo `mercato-mobile-sync` (`lib/adapters/wms/tasks.ts`), czyta `wms_ops_tasks` i wykonuje komendy `wms_ops.tasks.*`.
* pull: kierownik (`wms_ops.manage`) dostaje wszystkie zadania ogólne organizacji, pozostali (operator) **tylko zadania przypisane do siebie** (§11.7 d); pola rekordu:
  `taskType, status, priority, reference, warehouseId, assignedTo, sourceType, sourceId, sourceRef, parentTaskId, payload, result (bez strokes), exception, approval, createdAt, startedAt, completedAt`
* push: tylko `update` z `payload.action`: `start`, `complete` (`result`), `report_exception`, a dla uprawnionych `assign`, `cancel`, `reopen`, `approve`, `reject`
* `requiresVersionCheck`: `false` dla `start`, `complete`, `report_exception` (operator nie może przegrać z edycją priorytetu przez kierownika), `true` dla reszty
* cechy: pull wymaga `wms_ops.execute` **lub** `wms_ops.view`; push per akcja jak w §3; dodatkowo cechy OM potrzebne do skutków
  (`wms.receive_inventory` dla receiving/quality, `wms.adjust_inventory` dla picking/packing/dispatch/transfer)
* błędy: konflikt stanu (np. zadanie anulowane w czasie pracy offline) ⇒ `STATE_CONFLICT`; naruszenie reguły (zła ilość, zła lokalizacja) ⇒ `VALIDATION_ERROR`/`BUSINESS_RULE`; brak cechy ⇒ `FORBIDDEN`
* ruch `ship` – księgowanie wyjścia towaru: **sprawdzone w kodzie OM 0.10.1**: `wms.inventory.move` (typ `ship`) wymaga lokalizacji docelowej w tym samym magazynie (zapas zostaje na stanie), a żadna komenda nie tworzy ruchu `ship` ani nie ustawia rezerwacji `fulfilled`. Dlatego wyjście towaru to `wms.inventory.adjust` z ujemną różnicą z lokalizacji wyjściowej, `reasonCode: 'SHIPPED'`, `referenceType: 'so'|'manual'`, `referenceId` wg §11.1 (nie `taskId`), po jednym ruchu na pozycję paczki (SSCC w `metadata`). W księdze OM jest to ruch typu `adjust`, nie `ship` (ograniczenie, patrz §11.3).

## 10. Aplikacja Flutter

* zakładka „Odkładanie” → **„Zadania”**: wspólna kolejka zadań przypisanych do zalogowanego użytkownika (putaway + `wms.task`),
  sort: priorytet rosnąco, potem data utworzenia; filtry Aktywne / Wymagają uwagi / Historia; plakietki typu i statusu
* szczegóły zadania: instrukcja odpowiednia dla typu, kroki skanowania wg §4, przycisk „Zgłoś problem” (powody z §5), ekran wyniku
  (status, zatwierdzenie kierownika, ruchy), podpis odręczny (§7) tam, gdzie przewiduje to typ
* offline: akcje `start`, `complete`, `report_exception` trafiają do outboxu (jak w putaway); stan „Oczekuje na synchronizację”
* Drift: nowa tabela lokalna `wms_task` (schema 4 → 5), JSON-y jako tekst; `FakeWmsServer` odwzorowuje reguły (uprawnienia, czterech oczu, zatwierdzenia)
* skan: pole tekstowe/skaner/kamera jak w putaway; SSCC generowane lokalnie

## 11. Decyzje backendu i zmiany względem pierwszej wersji kontraktu (Sprint II)

Wszystko poniżej jest zaimplementowane i sprawdzone testem `test/live/wms-tasks-check.mjs` (repo `mercato-mobile-sync`). Zmiany są **addytywne**, poza pozycją 11.1.

### 11.1 Skutki w OM: klucze i `referenceId` (zmiana)
* `effectKey = taskId:lineKey:kind`; `kind`: `receive`, `qc_fail` (quality), `release_reservation` (klucz `taskId:rsv-<id rezerwacji>:release`), `pick`, `rereserve`, `pack`, `ship` (`lineKey = packageId:klucz pozycji`), `transfer`.
* `referenceId` ruchu = `stableUuid('wms_ops:' + effectKey)` (sha256 ułożony jako UUID v5), **zamiast `taskId`**. Powrót do zadania: `metadata.wmsOpsTaskId`, `wmsOpsTaskType`, `wmsOpsReference`, `effectKey`, `effectKind` w każdym ruchu (API ruchów OM filtruje po `referenceId`). Dla `wms.asns.receive-line` ten sam seed jest `idempotencyKey`.
* Każde zadanie zapisuje w `result`: `effectPlan[]` (zamrożony plan skutków, liczony raz), `effects[]` (wykonane: `effectKey`, `kind`, `lineKey`, `movementId`, `movementIds`, `at`, dla receive-line też `putawayTaskIds`), `effectsState` (`pending` `applied` `failed`), `followUpsState`, `finalizedFrom`, `lastEffectError`.
* Atomowość: przejście do `done` to jeden warunkowy `UPDATE … WHERE status IN (…) RETURNING` (zadanie przejmuje tylko jedno żądanie), potem skutki po kolei, każdy zapisany w `effects[]`. Błąd **zanim cokolwiek zostało zaksięgowane** (np. `insufficient_stock`): zadanie wraca do poprzedniego statusu (`in_progress` / `awaiting_approval`) i operator widzi błąd. Błąd **po** częściowym księgowaniu: zadanie zostaje `done` z `effectsState: 'failed'`; powtórne `complete` albo `approve` dokończa brakujące skutki (nie dubluje zapisanych). Przed jakąkolwiek zmianą działa `preflight` (stany magazynowe, stan ASN), więc typowe błędy kończą się czysto.

### 11.2 Rezerwacje i picking z zamówieniem (decyzja)
Sprawdzone w OM 0.10.1: subskrybent `sales.order.confirmed` sam rezerwuje zapas pod zamówienie (`wms.inventory.reserve`, `sourceType: 'order'`, `sourceId` = id zamówienia, przełącznik `wms_integration_sales_order_inventory`), anulowanie zamówienia zwalnia rezerwacje; żadna komenda nie ustawia `fulfilled`, a `wms.inventory.move` nie zużywa rezerwacji i wymaga dostępnego zapasu (stan − zarezerwowane − zaalokowane), więc zebranie zarezerwowanego towaru bez zwolnienia rezerwacji kończy się `insufficient_stock`. Dlatego:
* tworzenie zadania picking **niczego nie rezerwuje** (OM zrobił to przy potwierdzeniu zamówienia); `payload.salesOrderId` / `salesOrderNumber` tylko wiążą zadanie z zamówieniem (`sourceType: 'sales_order'`);
* przy `complete` (po ewentualnym zatwierdzeniu) dla wariantów z `pickedQty > 0`: (1) `wms.inventory.release` aktywnych rezerwacji tego zamówienia w magazynie zadania, (2) ruchy `pick` z lokalizacji źródłowej do `pickToLocationId`, (3) `wms.inventory.reserve` na nowo reszty niezebranej (zarezerwowane − zebrane; jeśli OM odmówi, np. brak wolnego zapasu, pomijane i zapisane w `effects[]` jako `skipped`). Nie wołamy `re-run-reservation` (zdublowałby rezerwacje);
* zadania bez zamówienia (`manual`) po prostu przesuwają zapas.

### 11.3 Ograniczenia OM, których backend nie obejdzie
* **Wyjście towaru (dispatch)** jest w księdze OM ruchem typu `adjust` (`reasonCode SHIPPED`), nie `ship`; raporty OM po typie ruchu go nie rozpoznają, rozpoznaje go `metadata.effectKind = 'ship'` i `reasonCode`. Ilość w ruchu jest ze znakiem (ujemna).
* **Quality**: OM trzyma jeden `qcStatus` na linię ASN. Linia `passed` księguje `acceptedQty = countedQty − rejectedQty` (odrzucone sztuki zostają tylko w wyniku zadania i historii, bez ruchu), linia `failed` to wyłącznie zapis audytowy (`received_qty` rośnie, zapasu brak). `extras` (towar spoza awizo) są zapisane w wyniku jako rozbieżność, ale nie są księgowane (nie mają linii ASN). Awizo `closed` / `received` nie przyjmie już towaru (409 `invalid_receipt_state`), więc quality tworzy się tylko dla awiz `draft` / `in_transit`.
* **Pallet** (`transfer` z `unit: 'pallet'`) to w OM zestaw pozycji ruszany razem z jednej lokalizacji; `palletCode` to zeskanowany kod nośnika, nie encja OM.

### 11.4 Uzupełnienia kształtu danych (addytywne)
* **Numer**: `PREFIX-YYYYMMDD-NNNN` (data UTC, numer = max + 1 w organizacji i dniu), prefiksy `RCV` `QC` `PICK` `PACK` `DISP` `TRF`; putaway w wspólnej liście ma syntetyczny numer `PUT-<8 pierwszych znaków id wielkimi literami>`.
* **approval**: oprócz pól z §6 `reasons[]` (wszystkie znalezione powody, pierwszy = `reason`) i `history[]` (każda decyzja: `decision`, `by`, `at`, `comment`, `reason`, przy odrzuceniu `previousResult` bez strokes). `disposition`: tylko quality (`accept_actual` domyślnie, `reject` = odrzucenie, wymaga komentarza).
* **receiving**: plan `asnId`, `stagingLocationId`, `dockLocationId?`, `carrier?`, `expectedVehiclePlate?`, `expectedPallets?`, `requireDriverSignature` (domyślnie true), `autoFollowUp`. Wynik: `transport {driverName, vehiclePlate, trailerPlate?, sealNumber?, sealIntact, documentNumber}`, `palletsCount?`, `remarks[{code: damage|shortage|overage|other, text}]`, `signatures` (receiver obowiązkowy i podpisany; driver podpisany **albo odmowa z powodem**). Powody: `damage`, `seal_broken` (`sealIntact: false`), `driver_refused`. Skutki w OM: brak (towar liczy quality); follow-up quality bierze z awizo ilości do przyjęcia (oczekiwane − przyjęte).
* **quality**: linia planu `{key, receivingLineId, variantId, quantity}`; wynik linii `{key, countedQty, acceptedQty?, rejectedQty?, qcStatus: passed|failed, rejectionReason?}` (`failed` ⇒ `acceptedQty = 0`; `rejectedQty > 0` wymaga `rejectionReason`), `extras[]`. Powód zatwierdzenia `discrepancy`: liczba ≠ plan, `failed`, odrzucone sztuki albo `extras`.
* **picking**: plan `pickToLocationId`, `outboundLocationId?` (dokąd trafi spakowane; domyślnie pierwsza lokalizacja `dock`, inaczej pierwsza `staging` ≠ pickTo; gdy brak, follow-up packing nie powstaje), `salesOrderId?`, `salesOrderNumber`, linie `{key, variantId, quantity, fromLocationId, lotId?}`. Wynik linii `{key, pickedQty, fromLocationId?, shortReason?}` (`shortReason`: `missing_stock` `damaged` `other`, wymagany przy braku). Powód `short_pick`.
* **packing**: plan `pickingTaskId?`, `packFromLocationId`, `outboundLocationId` (różna od packFrom), `salesOrderId?`, `salesOrderNumber?`, linie `{key, variantId, quantity, lotId?}`. Wynik `packages[{packageId (uuid), sscc, type: carton|pallet|other, weightKg?, contents[{key, quantity}]}]`; serwer dopisuje w `contents` `variantId` i `lotId` z planu. SSCC: 18 cyfr, cyfra kontrolna GS1, unikalny w organizacji wśród zadań packing w statusie `awaiting_approval` / `done` (sprawdzane pod blokadą advisory). Powód `pack_mismatch`: spakowano mniej niż zebrano.
* **dispatch**: plan `expectedPackages[{packageId}]` (klient podaje tylko `packageId`; serwer dopisuje `sscc`, `packingTaskId`, `packingReference`, `type`, `summary[{key, variantId, sku, quantity, lotId?}]`) z ukończonego zadania packing; paczka nie może być w innym aktywnym dispatch (409 `package_already_dispatched`); `outboundLocationId`, `salesOrderId/Number` z paczek, `carrier?`, `expectedVehiclePlate?`, `requireDriverSignature`. Wynik: `loaded[packageId]`, `missing` (**liczy serwer** = oczekiwane − załadowane), `transport {carrier?, driverName, vehiclePlate, trailerPlate?, sealNumber, documentNumber}`, `checklist {documentsHanded}`, podpisy. Powody w tej kolejności: `partial_shipment` (są `missing`), `driver_refused` (podpis kierowcy z `refused: true`, ta sama nazwa co w receiving), `unsigned` (brak podpisu kierowcy, gdy jest wymagany, albo `documentsHanded=false`); wszystkie znalezione trafiają do `approval.reasons`, pierwszy jest `reason` (§11.7 a). Skutki: ujemny `adjust` z `outboundLocationId` tylko dla załadowanych paczek.
* **transfer**: plan `unit: 'item'|'pallet'`, `fromLocationId`, `toLocationId`, `palletCode` (obowiązkowy dla palety), `lines`, `requireApproval` (⇒ powód `restricted_zone` **przed** ruchem). Wynik `lines[{key, movedQty}]`, `palletCode?`, `actualToLocationId?`; paleta: `movedQty` = ilość z planu dla każdej linii i zgodny `palletCode`. Ruch `type: transfer`, `referenceType: transfer`.
* **Wynik wspólny**: `performedAt` (nie później niż +5 min od teraz), `notes`, `exceptions[{lineKey?, type, expected?, actual?, reasonCode, note?}]`, `signatures[]` (maks. 6, role unikalne).
* **Statusy**: `complete` jest dozwolone z `open` (start domyślny) i `in_progress`; na `awaiting_approval` to operacja pusta (sukces); `reopen` zostawia `exception` (ostatni problem) i zdejmuje `started_at`; `assign` działa na `open`, `in_progress`, `blocked` i sprawdza, że wskazany użytkownik ma `wms_ops.execute` (422 `assignee_cannot_execute`); `update` zmienia plan tylko w `open` (pola z `updatablePlanFields` danego typu), priorytet także w `in_progress` / `blocked`; menedżer, który `start` na nieprzypisanym zadaniu, przejmuje je.

### 11.5 API web (uzupełnienia do §8)
* Błędy: `{ error: '<kod>', message?, details? }` z kodem HTTP: 401, 403 (cecha), 404 `task_not_found`, 409 (stan: `invalid_task_state`; reguła: `four_eyes_required`, `sscc_not_unique`, `insufficient_stock`, `package_already_dispatched`, `task_not_assigned_to_you`), 422 (walidacja).
* `GET /tasks`: `{ items, total, page, pageSize, totalPages }`; wiersz oprócz pól z §8: `sourceType`, `sourceId`, `parentTaskId`, `summary {title, quantity, from, to (KODY lokalizacji), fromLocationId, toLocationId, variantId, sku}`. Filtry: `type` i `status` (listy po przecinku), `assignedTo` (uuid albo `unassigned`), `attention=true`, `search` (numer, numer źródła, tekst planu: SKU, SSCC, numer zamówienia), `sortField` (`updatedAt` domyślnie malejąco, `createdAt`, `priority`, `reference`, `status`, `taskType`), `sortDir`. Paginacja i suma w SQL.
* `POST /tasks`: ciało = `taskType`, `warehouseId`, `assignedTo?`, `priority?` + pola planu płasko albo w `payload`; odpowiedź 201 `{ id, taskId, taskType, reference, status, task }`. Dla `putaway`: pola jak w Sprincie I (`variantId`, `sourceLocationId`, `targetLocationId`, `quantity`), wołana komenda OM `wms.putaway-tasks.create-from-balance` (cecha dodatkowo `wms.manage_putaway`).
* `POST /tasks/:id/actions`: `{ taskType, action, … }`, `action`: `assign` `update` `cancel` `reopen` `approve` `reject` oraz (dla kierownika) `start` `complete` `report_exception`; odpowiedź `{ id, taskId, taskType, reference, status, task }` (pełny rekord z `result`, także ze strokes). Dla `putaway`: `assign`, `update` (`priority`, `targetLocationId`), `cancel` przez komendy OM.
* `GET /tasks/:type/:id`: `{ task, events[{id, eventType, actorId, at, data}], effects[…] }`; `effects` to ruchy OM znalezione po `metadata.wmsOpsTaskId` i po `movementIds` z wyniku, z kodami lokalizacji i SKU (`movementType`, `quantity` ze znakiem dla `adjust`). `GET /tasks/:type/:id/result` (Sprint I) działa też dla typów ogólnych: `{type, taskId, movement, movements, targetStock: null}`.
* `GET /labels`: dodatkowo `taskIds` ⇒ `tasks: { <id>: { label: numer, secondary } }`.
* Lookups (`{ items: [...] }`, parametr `pageSize`, domyślnie 50, maks. 200; wszystkie wymagają `wms_ops.view`): `variants {id, sku, name}` (`search`); `locations {id, code, type, warehouseId, isActive}` (`warehouseId`, `type` listą, `search`, `includeInactive`); `balances {id, variantId, sku, name, locationId, locationCode, locationType, warehouseId, lotId, lotNumber, onHand, reserved, allocated, available}` (`warehouseId`, `locationId`, `variantId`, `search`, `includeEmpty`; domyślnie tylko niezerowe); `asns {id, number, referenceNumber, status, expectedAt, warehouseId, vendor, carrier (zawsze null), lines[{id, variantId, sku, name, expectedQty, receivedQty, qcStatus, lotNumber, lotId (null)}]}` (`status` domyślnie `draft,in_transit,received`, `warehouseId`, `search`); `sales-orders {id, number, status, customer, warehouseId, lines[{id, variantId, sku, name, quantity}]}` (`search`, `warehouseId`; bez anulowanych; `warehouseId` z przypisania WMS, często null); `packages {packageId, sscc, type, weightKg, packingTaskId, packingReference, salesOrderId, warehouseId, contents[{key, variantId, sku, name, quantity}]}` (`warehouseId`, `search`; tylko paczki z ukończonego packing ze skutkami w OM i bez aktywnego dispatch).
* Cechy: `wms_ops.view` (lista, szczegóły, lookups), `create`, `manage`, `approve`, `execute` jak w §8; **cechy są sprawdzane także wewnątrz komend** (OM 0.10 sprawdza je tylko na trasach HTTP).

### 11.6 Synchronizacja (uzupełnienia do §9)
* Adapter `wms.task` jest zarejestrowany w `wmsOperationalAdapters`; pull wymaga `wms_ops.execute` albo `wms_ops.view` (nowe pole adaptera `readAlternatives`). `requiresVersionCheck`: `false` dla `start`, `complete`, `report_exception`.
* Do kodów 409 mapowanych na `STATE_CONFLICT` doszły `invalid_task_state` i `task_not_assigned_to_you`; pozostałe 409 to `BUSINESS_RULE` (`message` = kod). Szczegóły: `docs/wms-sync-contract.md` §3.5.

### 11.7 Decyzje integracji (Sprint II, test E2E na żywo `live_om_e2e_test.dart`)
Pytania agenta mobile i różnice wykryte przy przejściu pełnej ścieżki każdego typu na żywym OM. Zaimplementowane w backendzie, adapterze, aplikacji i `FakeWmsServer`; sprawdzone w `wms-tasks-check.mjs` i teście E2E.
* **(a) Odmowa podpisu kierowcy = `driver_refused` w receiving i w dispatch** (jedna nazwa; etykieta w panelu web już istnieje: `wms_ops.approval.reason.driver_refused`). `unsigned` w dispatch zostaje dla braku podpisu kierowcy (gdy `requireDriverSignature`) i `documentsHanded=false`. Kolejność powodów dispatch: `partial_shipment`, `driver_refused`, `unsigned` (`lib/approvals.ts`); zmiana względem wcześniejszego zachowania: odmowa kierowcy w dispatch dawała `unsigned`.
* **(b) Transfer `unit: 'item'`: przesunięcie częściowe jest dozwolone**: `0 < movedQty ≤ ilość z planu` dla każdej linii (backend i aplikacja tak samo; wcześniej backend akceptował też `movedQty = 0`, teraz 422 `invalid_quantity`: linia, której nie da się ruszyć wcale, to `report_exception`). Nieprzeniesiona reszta zostaje w lokalizacji źródłowej, zadanie kończy się `done` bez zatwierdzenia (poza `requireApproval`). `unit: 'pallet'`: tylko całość (`pallet_partial`).
* **(c) Quality: pełny zestaw pól, serwer nie ufa klientowi.** Linia wyniku: `{key, countedQty, acceptedQty, rejectedQty, qcStatus, rejectionReason?}`. Reguły (422 `quantity_mismatch` / `rejection_reason_required`): `acceptedQty + rejectedQty = countedQty` (brakująca połowa jest wyliczana z drugiej; bez obu `passed` przyjmuje całość, `failed` odrzuca całość); `failed` oznacza **zero przyjętych** (OM trzyma jeden `qcStatus` na linię ASN), więc `failed` z `acceptedQty > 0` to 422; `passed` z `acceptedQty = 0` i `countedQty > 0` serwer sam zamienia na `failed`; `rejectedQty > 0` wymaga `rejectionReason`. Częściowo odrzucona linia jest więc `passed` (przyjęte sztuki trafiają do OM, odrzucone tylko do wyniku), całkowicie odrzucona to `failed` (zapis audytowy `qc_fail`). Aplikacja buduje linię przez `TaskResults.qualityLine` (pakiet `om_offline_sync`), z tą samą regułą; odrzucona sztuka zawsze oznacza zatwierdzenie kierownika (`discrepancy`), także po stronie przewidywania w telefonie.
* **(d) Pull `wms.task`**: kierownik (cecha `wms_ops.manage`: `admin`, `supervisor`) widzi wszystkie zadania organizacji, operator tylko zadania z `assignedTo` = on sam. Zadań nieprzypisanych operator nie dostaje (nie może ich ani rozpocząć, ani zakończyć: przydziela kierownik w panelu). Zadanie przekazane innej osobie wraca jeszcze do dawnego wykonawcy (z nowym `assignedTo`; wpis `assigned` w historii z `data.from`), żeby telefon zdjął je z kolejki zamiast trzymać nieaktualną kopię. Adapter: pole `restrict` konfiguracji `readOnlyWmsAdapter` + `authorize` w `PullContext`. Aplikacja nadal filtruje kolejkę po `assignedTo`.
* **(e) `result.actualToLocationId` (transfer)** = lokalizacja docelowa faktycznie zeskanowana przez operatora. Aplikacja przepuszcza tylko cel z planu (`wrong_location` w `TaskRules`), więc zwykle jest równe `toLocationId`. Backend jest szerszy: dopuszcza inną lokalizację tego samego magazynu (różną od źródła; 422 `same_location` / nieznana lokalizacja), **księguje ruch do niej** (nie do planowanej), a panel web pokazuje rozbieżność z planem. Pole jest opcjonalne (brak = cel z planu).
* **Kind efektów quality**: `receive` (przyjęte sztuki linii `passed`) i `qc_fail` (linia `failed`, tylko audyt); odrzucone sztuki linii `passed` nie są efektem. `FakeWmsServer` odwzorowuje to samo.
