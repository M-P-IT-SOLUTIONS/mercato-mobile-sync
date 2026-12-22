# Zgody, podpisy i potwierdzenia w procesach magazynowych - research

Data: 2026-12-22. Zakres: 6 procesów magazynowych. Legenda pewności:
- **[Źródło]** - wynika wprost ze źródła (parafraza), URL w sekcji "Źródła".
- **[Praktyka]** - typowa praktyka branżowa / dokumentacja dostawców WMS (nie przepis).
- **[Propozycja]** - wniosek autora researchu, do decyzji projektowej.

Zastrzeżenie: to nie jest porada prawna. Nie znaleziono w sieci jednego autorytatywnego źródła, które mówiłoby "w WMS krok X wymaga podpisu Y" - wymagania prawne dotyczą głównie dokumentów transportowych (CMR, ADR), księgowych (ustawa o rachunkowości) i akcyzy; reszta to praktyka i konfiguracja SOP danej firmy.

---

## 0. Podstawy prawne (tylko to, co istotne)

| Obszar | Co wynika | Wpływ na WMS |
|---|---|---|
| Ustawa o rachunkowości, art. 21 | Dowód księgowy musi zawierać m.in. stwierdzenie sprawdzenia i zakwalifikowania do ujęcia w księgach wraz z podpisem osoby odpowiedzialnej (art. 21 ust. 1 pkt 6). Dowód ma być rzetelny (zgodny z rzeczywistością), kompletny i bez błędów rachunkowych. [Źródło] | PZ/WZ/MM/RW to dowody wewnętrzne/własne; ustawa nie narzuca wzorów ani tego, które operacje dokumentować - określa to instrukcja obiegu dokumentów kierownika jednostki. Dokument elektroniczny jest dopuszczalny (art. 21 ust. 1a). [Źródło] |
| Dokumenty magazynowe | PZ = przyjęcie z zewnątrz (sporządza magazynier w dniu przyjęcia), WZ = wydanie na zewnątrz, MM = przesunięcie międzymagazynowe, RW = rozchód wewnętrzny, PW = przychód wewnętrzny. Nadwyżki/niedobory ujawnione w inwentaryzacji dokumentuje się PW/RW. [Źródło] | Każda zmiana stanu księgowego = dokument z numerem, datą i osobą odpowiedzialną. |
| JPK_MAG | Struktura JPK_MAG(2) opisuje PZ, WZ, RW i MM; wg broszury MF obowiązuje od 1.01.2027 (informacja z jednego wyniku wyszukiwania - zweryfikować). [Źródło, do weryfikacji] | Warto trzymać dane PZ/WZ/RW/MM w uporządkowanej, raportowalnej postaci. |
| Konwencja CMR (transport międzynarodowy drogowy) | List przewozowy w 3 oryginałach podpisanych przez nadawcę i przewoźnika (art. 5; dopuszczalna pieczęć/podpis drukowany, jeśli prawo kraju wystawienia pozwala). Art. 6 wymienia obowiązkowe dane (data/miejsce wystawienia, strony, miejsce i data przejęcia, opis towaru, liczba paczek i znaki, waga brutto itd.) - **numer rejestracyjny i plomba NIE są wymienione w art. 6** (to praktyka). Art. 8: przewoźnik sprawdza liczbę paczek/znaki i widoczny stan towaru i opakowania, a zastrzeżenia wpisuje do listu; wiążą nadawcę tylko, jeśli je wyraźnie zaakceptował. Art. 9: brak zastrzeżeń = domniemanie, że towar przyjęto w dobrym stanie i w podanej ilości. Art. 30: odbiorca przyjmujący bez sprawdzenia / bez zastrzeżeń - domniemanie, że towar dotarł zgodnie z listem; uszkodzenia widoczne - zastrzeżenie najpóźniej przy dostawie; niewidoczne - pisemnie w 7 dni (bez niedziel i świąt); opóźnienie - pisemnie w 21 dni. [Źródło] | Przy odbiorze CMR system musi umożliwić zapis zastrzeżeń **w momencie odbioru** (wpis do listu + zdjęcie) i przypomnieć o 7-dniowym terminie dla szkód ukrytych. |
| Transport krajowy (Prawo przewozowe) | Przy szkodach częściowych (ubytek/uszkodzenie) potrzebny jest protokół szkody; przy braku współpracy przewoźnika odbiorca może go sporządzić sam, najlepiej w obecności osób trzecich; zastrzeżenie o szkodzie ukrytej - 7 dni (wg rp.pl; wzór protokołu określa rozporządzenie z 24.02.2006). [Źródło] | Szablon protokołu szkody + zdjęcia + oświadczenie kierowcy/świadka. |
| ADR (towary niebezpieczne) | Dokument przewozowy z 5.4.1 towarzyszy przesyłce; w pojeździe m.in. zaświadczenie ADR kierowcy, instrukcje pisemne; obowiązki uczestników w dziale 1.4 (nadawca, załadowca, przewoźnik); ewidencja operacji przewozowych min. 3 miesiące (5.4.4, wg rp.pl); naruszenie ADR przy kontroli = wstrzymanie przewozu. Pełnych brzmień 1.4.2.1/5.4.1 nie udało się pobrać - sprawdzić w oficjalnym tekście ADR (gov.pl / eli.gov.pl, Dz.U. 2023 poz. 891 lub nowsze). [Źródło, częściowe] | Dla ADR: obowiązkowa lista kontrolna załadunku + dokument przewozowy + dane kierowcy (nr zaświadczenia ADR). |
| Akcyza (alkohol) | Wyroby akcyzowe przemieszczane w EMCS: e-AD (zawieszenie akcyzy) lub e-DD (poza zawieszeniem); odbiorca potwierdza odbiór w systemie (raport odbioru; przy e-DD komunikat DD818), wg jednego źródła w 5 dniach roboczych. [Źródło, częściowe] | Jeśli magazyn obsługuje alkohol w procedurze akcyzowej - w WMS pole "numer e-DD/ARC" i status potwierdzenia odbioru. Nie znaleziono źródła wymagającego "drugiej osoby" przy kompletacji alkoholu - to wymóg klienta/polityki ochrony, nie przepis. |
| GS1 / SSCC | SSCC jest jedynym obowiązkowym elementem etykiety logistycznej GS1; kod GS1-128. Etykieta przewoźnika nie jest automatycznie etykietą GS1. [Źródło] | Generowanie i skanowanie SSCC jako "podpis" jednostki logistycznej. |

---

## 1. Receiving - odbiór dostawy z transportu

**(a) Dokumenty / podpisy / dlaczego**
- Dokument przewozowy: CMR (międzynarodowy) lub list przewozowy (krajowy); dokument dostawcy (WZ/packing list/awizo ASN); wewnętrznie PZ (po przyjęciu). [Źródło]
- Podpis odbierającego i kierowcy na dokumencie przewozowym z adnotacją o stanie (uszkodzenia, braki, różnice) - bo brak zastrzeżeń daje domniemanie, że towar dotarł zgodnie z listem (CMR art. 30/9). [Źródło]
- Plomba: porównanie numeru plomby z dokumentem **przed** zerwaniem; niezgodność = powód odmowy/zastrzeżenia [Praktyka: checklisty dostawców i CTPAT].
- Tablica rejestracyjna ciągnika i naczepy, dane kierowcy, okno rampy (slot) - praktyka kontroli dostępu i identyfikacji w razie szkody/reklamacji [Praktyka].
- Dokumentacja szkody: zdjęcia, protokół szkody, oświadczenie kierowcy i świadków (prawnicy radzą zabezpieczać dowody od razu) [Źródło].
- PZ: sporządza magazynier w dniu przyjęcia; podstawa ujęcia w księgach [Źródło].

**(b) Minimalny zestaw danych do zapisania**
- ID zadania/dostawy, powiązanie z ASN/PO/numerem WZ dostawcy/numerem CMR.
- Czas: przyjazd, początek i koniec rozładunku, slot rampy, numer rampy.
- Osoba odbierająca (user + imię/nazwisko), zmiana.
- Kierowca (imię/nazwisko, firma przewoźnika), nr rej. ciągnika i naczepy.
- Numer plomby (przy przyjeździe), stan plomby (nienaruszona / uszkodzona / brak), numer plomby po otwarciu = zgodna/niezgodna.
- Wynik wstępnej kontroli: liczba jednostek wg dokumentu vs fizycznie; stan opakowań (OK/uszkodzone).
- Adnotacja zastrzeżeń (tekst + zdjęcia) i informacja, czy kierowca ją podpisał/odmówił.
- Podpis kierowcy i odbierającego (obraz podpisu lub potwierdzenie imię+PIN) oraz nr dokumentu PZ po zatwierdzeniu.

**(c) Obowiązkowe vs konfigurowalne**
- Obowiązkowe (rekomendacja): identyfikacja odbierającego (user), data/czas, powiązanie z dokumentem dostawy, wpis zastrzeżeń **gdy** jest rozbieżność lub uszkodzenie (zastrzeżenie przy odbiorze ma wagę prawną). [Propozycja oparta o CMR art. 30]
- Konfigurowalne: podpis kierowcy (wymagany dla CMR/transportu zewnętrznego, opcjonalny dla dostaw własnych/kurierskich), numer plomby (wymagany, jeśli transport plombowany), nr rejestracyjny, zdjęcia (wymagane przy uszkodzeniu), okno rampy.
- Praktyczny kompromis: kierowca bywa niedostępny (pośpiech, odmowa) - system powinien pozwolić na "kierowca odmówił podpisu" z adnotacją i świadkiem/drugą osobą zamiast blokować odbiór. [Propozycja]

**(d) Wyjątki i kto zatwierdza**
- Uszkodzenie opakowania/towaru: zastrzeżenie na dokumencie + zdjęcia; przyjęcie warunkowe lub odmowa; decyzja kierownika zmiany/jakości (źródła nie wskazują jednoznacznie, kto - to praktyka SOP). [Praktyka]
- Różnice ilościowe (niedobór/nadwyżka vs dokument): wpis zastrzeżenia + rekord rozbieżności w WMS (PO/ASN, opis, zdjęcia); dla wysokiej wartości - druga osoba weryfikuje liczenie. [Źródło: Racklify]
- Brak/uszkodzona plomba lub niezgodny numer: nie przyjmować bez decyzji kierownika; adnotacja w CMR. [Praktyka]
- Szkoda ukryta wykryta po rozładunku: pisemne zastrzeżenie do przewoźnika w 7 dni (CMR i krajowy wg rp.pl). [Źródło] -> w WMS: zadanie z terminem i przypomnieniem.
- Towar nieawizowany / brak zamówienia: przyjęcie tylko za zgodą kierownika/zakupów [Praktyka].

---

## 2. Quality / inspekcja przyjęcia (skan vs ASN, AQL, kwarantanna)

**(a) Dokumenty / zgody / dlaczego**
- Porównanie skanowanych pozycji z awizo (ASN)/PO: ilość, SKU, partia, data ważności [Praktyka].
- Gdy wykryto rozbieżność, przepływ dostawy zatrzymuje się, kartony/palety oznacza się i kwarantannuje (nie mogą być odłożone ani skompletowane); tworzy się rekord rozbieżności z numerami PO/ASN i opisem; informuje się przełożonego/kontrolę zapasów/jakość, która ustala dyspozycję [Źródło: Racklify, Process.st].
- Wyniki: raport/protokół rozbieżności z kodami przyczyn (ujednolicone kody wyjątków); korekty o wpływie finansowym - zatwierdzenie przez finanse w razie potrzeby [Źródło]. Przykład Comarch: protokół przyjęcia (PRP) rejestruje, co faktycznie dotarło i w jakim stanie; kody rozbieżności ze słownika; dokument zatwierdzany dopiero po wprowadzeniu wszystkich pozycji [Źródło].
- Kontrola jakościowa z próbkowaniem: w Infor WMS reguła QC sampling powoduje, że wszystkie LPN z ASN trafiają na blokadę (hold code), a zadania putaway są "Held by System"; w Dynamics 365 powiązanie jakości definiuje testy, AQL i plan próbkowania [Źródło].
- AQL (ISO 2859-1 / ANSI Z1.4): rozmiar próbki wynika z wielkości partii i poziomu kontroli (domyślnie General Level II); wady krytyczne zwykle AQL 0, większe 2,5 %, mniejsze 4 % - to powszechne wartości domyślne, nie wymóg normy; tabele są płatne, wartości weryfikować. Przykład: AQL 1, próbka 125 (litera K) = przyjęcie 3 wady, odrzucenie 4 [Źródło].
- Zasada czterech oczu: dla wysokiej wartości lub gdy zamówienie zależy od zapasu - druga osoba weryfikuje liczenie [Źródło: Racklify]; rozdzielenie liczącego i zatwierdzającego korektę (segregacja obowiązków) [Źródło: szablon audytu]; progi wartościowe i procentowe uruchamiają ręczne zatwierdzenie przez nadzorcę (np. Oracle WMS cycle count approval) [Źródło]. Wartości progów są przykładowe - ustala firma.
- Zwolnienie z kwarantanny: status "dostępny" dopiero po elektronicznym zatwierdzeniu przez jakość/wyznaczoną osobę; dla wysokiego ryzyka podwójna autoryzacja (jakość + operacje) [Źródło: Racklify/SG Systems].

**(b) Minimalny zestaw danych**
- Kto skanował, kiedy, ilość skanowana vs awizowana vs zamówiona, SKU/partia/termin ważności.
- Wynik kontroli (zgodne / rozbieżne / odrzucone / warunkowo), plan próbkowania (poziom, AQL, wielkość próbki, liczba wad: krytyczne/większe/mniejsze).
- Kod przyczyny rozbieżności + opis + zdjęcia.
- Status zapasu po inspekcji (dostępny / kwarantanna / zablokowany / zwrot do dostawcy).
- Zatwierdzający (user, czas, uzasadnienie, ewentualnie druga osoba), numer protokołu rozbieżności.

**(c) Obowiązkowe vs konfigurowalne**
- Obowiązkowe: zapis rozbieżności z kodem przyczyny; blokada putaway dla pozycji z rozbieżnością/QC; zatwierdzenie dyspozycji przez osobę z uprawnieniem (nie tę, która skanowała). [Propozycja]
- Konfigurowalne: czy kontrola jakościowa obowiązuje dla danego SKU/dostawcy; plan AQL; progi tolerancji (np. ±0 dla wysokiej wartości, ±x % dla masowych); czy wymagana druga osoba (próg wartości); czy wymagane zdjęcia.

**(d) Wyjątki i kto zatwierdza**
- Niedobór: korekta PZ do ilości fizycznej + reklamacja do dostawcy; zatwierdza kierownik/zakupy (przy wartości powyżej progu - finanse). [Praktyka/Racklify]
- Nadwyżka: przyjęcie nadwyżki wymaga zgody (zakupy/kierownik) lub zwrot; w inwentaryzacji dokumentowana PW. [Praktyka + Źródło: infor.pl]
- Uszkodzenie/wada: kwarantanna; decyzja: zwrot/rabat/przyjęcie warunkowe/złom - jakość lub kierownik; zwolnienie tylko przez wyznaczoną osobę (czasem dwie).
- Zła pozycja/zła etykieta: błąd liczenia/etykietowania vs faktyczny brak - klasyfikacja przez drugiego weryfikatora.

---

## 3. Putaway - odkładanie na półki

**(a) Dokumenty / zgody**
- Zwykle brak dokumentu zewnętrznego; wystarczy potwierdzenie przez **skan lokalizacji** (i palety/produktu) zgodnej z sugestią systemu. Dokumentem księgowym jest już PZ; putaway to ruch wewnętrzny (zmiana lokalizacji, nie stanu). [Praktyka]
- Systemy WMS sugerują lokalizację, a użytkownik może ją nadpisać (Infor, Oracle, JD Edwards); nadpisanie bywa: zablokowane, dozwolone z ostrzeżeniem lub z kodem przyczyny (Dynamics - "work exception code"; Oracle - flaga Auto Reject dla niezgodnego typu lokalizacji; błąd "Insufficient Capacity" dla pełnej lokalizacji) [Źródło]. Nie znaleziono wzorca z routingiem do kierownika - to rozszerzenie.
- Pozycje na blokadzie/kwarantannie nie mogą być odłożone do lokalizacji dostępnej (patrz p. 2).

**(b) Minimalny zestaw danych**
- Kto, kiedy, SKU/LPN/partia, ilość, lokalizacja źródłowa (strefa przyjęć), lokalizacja sugerowana, lokalizacja faktyczna (zeskanowana), czy nadpisano + kod przyczyny + ewentualny zatwierdzający.

**(c) Obowiązkowe vs konfigurowalne**
- Obowiązkowe: skan lokalizacji docelowej (potwierdzenie fizyczne); zgodność strefy/typu lokalizacji (kwarantanna <-> dostępna).
- Konfigurowalne: nadpisanie sugestii (zablokowane / z kodem przyczyny / za zgodą kierownika); skan produktu + lokalizacji (podwójny skan); kontrola pojemności i mieszania partii.
- Podpis ani PIN zwykle nie są potrzebne - tożsamość zapewnia logowanie na terminalu. [Praktyka]

**(d) Wyjątki**
- Lokalizacja pełna / zajęta / uszkodzona: wybór alternatywy w tej samej strefie (nadpisanie) - operator, z kodem przyczyny; poza strefą - kierownik. [Propozycja]
- Zła lokalizacja (zeskanowano inną niż sugerowana): ostrzeżenie + potwierdzenie; blokada, jeśli niezgodny typ (np. produkt chłodzony, ADR, wysokiej wartości w strefie ogólnej).
- Brak miejsca / towar nie mieści się: zadanie "do decyzji" u kierownika.

---

## 4. Picking + packing

**(a) Dokumenty / zgody**
- Zbiórka: lista kompletacyjna/zadania; potwierdzenie = skan lokalizacji i produktu (ilość, partia) [Praktyka].
- Pakowanie: lista pakowa, etykieta wysyłkowa/logistyczna z SSCC (GS1-128); skan SSCC w WMS potwierdza zawartość i powiązanie z zamówieniem/ASN; checklisty pakowania wymagające generowania i weryfikacji SSCC przed wyjściem palety ze strefy pakowania [Źródło: GS1, Racklify].
- Kontrola spakowanego zamówienia: weryfikacja skanem (re-scan zawartości), ewentualnie kontrola wagi [Praktyka; Racklify wymienia weigh check].
- Towary specjalne: ADR - etykiety zagrożenia obok SSCC i automatyczna lista kontrolna ADR przed wysyłką (blog komercyjny, nie przepis); dokument przewozowy ADR i dane z 5.4.1 [Źródło, częściowe]. Wysoka wartość i alkohol: **nie znaleziono źródła przepisowego** wymagającego drugiej osoby; w praktyce wynika z polityki firmy/ubezpieczyciela/klienta. Alkohol w procedurze akcyzowej - patrz p. 0 (EMCS). [Brak źródła -> Propozycja]
- Druga osoba przy wysokiej wartości lub zamówieniu zależnym od zapasu - sugerowana jako weryfikator liczenia [Źródło: Racklify].

**(b) Minimalny zestaw danych**
- Kompletujący (user), czas, lokalizacja, SKU/partia, ilość zebrana vs zamówiona, ewentualny short-pick + powód.
- Pakujący (user), czas, stanowisko, zawartość paczki/palety (SKU i ilości), SSCC/numer paczki, waga/wymiary, nr listy pakowej.
- Weryfikator (user, czas, wynik) - jeśli kontrola drugiej osoby włączona.
- Dla ADR: klasa/UN, ilość, zatwierdzenie listy kontrolnej; dla alkoholu: numer e-DD/ARC (jeśli dotyczy).

**(c) Obowiązkowe vs konfigurowalne**
- Obowiązkowe: skan lokalizacji i produktu przy zbiórce (ew. skan produktu wystarczy); przypisanie SSCC/numeru paczki do zawartości; kto kompletował i pakował.
- Konfigurowalne: kontrola drugiej osoby (wg wartości zamówienia, kategorii SKU: wysoka wartość/ADR/alkohol/klient); kontrola wagi; podpis/PIN weryfikatora; lista kontrolna ADR; zdjęcie paczki.

**(d) Wyjątki**
- Brak towaru w lokalizacji (short pick): operator zgłasza, system proponuje inną lokalizację/zlecenie liczenia; zamknięcie braku (częściowa realizacja / backorder) zatwierdza kierownik zmiany lub planista. [Propozycja]
- Uszkodzenie przy zbiórce: przeniesienie do strefy zablokowanej, rekord uszkodzenia, korekta (RW) - zgoda kierownika, przy wysokiej wartości też druga osoba (segregacja liczącego i zatwierdzającego) [Źródło: segregacja obowiązków].
- Niezgodność skanu przy kontroli: paczka wraca do przepakowania; powtórna weryfikacja.
- Pozycje ADR/akcyza: brak kompletu dokumentów blokuje wysyłkę (ADR: wstrzymanie przewozu przy naruszeniu [Źródło]).

---

## 5. Dispatch / shipping - załadunek

**(a) Dokumenty / podpisy**
- WZ (wydanie na zewnątrz) - oryginał dla kontrahenta, kopia w firmie [Źródło]; list przewozowy/CMR podpisany przez nadawcę i przewoźnika (CMR art. 5); przewoźnik sprawdza liczbę paczek, znaki i widoczny stan i może wpisać zastrzeżenia (art. 8); brak zastrzeżeń = domniemanie dobrego stanu i zgodnej liczby (art. 9) [Źródło].
- Plomba: numer plomby wpisany w dokumentach; plomby z kontrolowanej puli i ewidencjonowane; wymiana plomby - zapis obu numerów; weryfikacja plomby przy wyjeździe (checklisty, CTPAT: numer i podpis osoby zakładającej) [Źródło: GoAudits, CBP, MangoApps].
- Numer rejestracyjny pojazdu/naczepy, dane kierowcy - dla identyfikacji i ewentualnych roszczeń [Praktyka].
- Kontrola pojazdu przed załadunkiem (czystość, stan techniczny naczepy) i zgodność załadowanych ilości z dokumentem (BOL) [Źródło: ATS, food-safety].
- ADR: dokument przewozowy (5.4.1), zaświadczenie ADR kierowcy, lista kontrolna załadunku; ewidencja min. 3 miesiące [Źródło, częściowe].
- Akcyza: e-DD/e-AD zanim towar opuści magazyn [Źródło, częściowe].

**(b) Minimalny zestaw danych**
- Numer WZ i CMR/listu, klient/odbiorca, lista SSCC/palet/paczek załadowanych (skan).
- Przewoźnik, kierowca (imię/nazwisko, ew. nr dokumentu), nr rej. ciągnika i naczepy.
- Numer plomby (nadany/stan), czas zamknięcia, osoba zakładająca plombę.
- Załadunek: początek/koniec, rampa, osoba ładująca, wynik kontroli naczepy.
- Podpis kierowcy i wydającego (protokół wydania), adnotacje/zastrzeżenia kierowcy (np. uszkodzone opakowania), zdjęcie załadowanego pojazdu/plomby (opcjonalnie).
- ADR: potwierdzenie listy kontrolnej. Akcyza: nr e-DD/ARC.

**(c) Obowiązkowe vs konfigurowalne**
- Obowiązkowe (rekomendacja): skan wszystkich jednostek do WZ (check ładunku: zgodność załadowanych SSCC z listą), identyfikacja wydającego, dane kierowcy i nr rejestracyjny dla transportu zewnętrznego, zamknięcie WZ dopiero po załadunku.
- Konfigurowalne: podpis kierowcy (odręczny/PIN) - wymagany przy odbiorze przez klienta/przewoźnika; numer plomby (gdy plombowanie stosowane); zdjęcia; kontrola naczepy; lista ADR (obowiązkowa dla klas ADR).

**(d) Wyjątki**
- Braki przy załadunku (nie wszystko skompletowane): wysyłka częściowa - zgoda kierownika wysyłek + aktualizacja WZ/CMR (korekta dokumentu przed podpisem). [Propozycja]
- Uszkodzenie ładunku: kierowca wpisuje zastrzeżenie; nadawca musi je wyraźnie zaakceptować, aby go wiązało (CMR art. 8-9) [Źródło] - system nie powinien automatycznie "akceptować" zastrzeżeń kierowcy bez kierownika.
- Kierowca nie chce podpisać: zapis odmowy + decyzja kierownika (wydać / wstrzymać).
- Niezgodność plomby przy wyjeździe: wstrzymanie; wymiana plomby z zapisem obu numerów.
- Brak dokumentów ADR/akcyzy: blokada wyjazdu.

---

## 6. Przesunięcie wewnętrzne

**(a) Dokumenty / zgody**
- **MM (międzymagazynowe)**: zmiana magazynu w ujęciu ewidencyjnym/księgowym; MM- zmniejsza stan w magazynie źródłowym, MM+ zwiększa w docelowym; w niektórych systemach MM+ powstaje z MM-; towar "znika" ze źródła z chwilą zatwierdzenia MM- (przy magazynach odległych). W Comarch protokół przyjęć (PRP) po stronie docelowej odnotowuje, co faktycznie dotarło i porównuje z MM [Źródło]. Wymaga dokumentu (dowód wewnętrzny) i osoby odpowiedzialnej w rozumieniu art. 21; szczegóły (kto podpisuje) reguluje instrukcja obiegu dokumentów [Źródło].
- **Przesunięcie między lokalizacjami w jednym magazynie**: ruch fizyczny bez zmiany magazynu księgowego - zwykle bez dokumentu MM; w WMS rejestrowane jako zadanie/ruch z skanem lokalizacji źródłowej i docelowej [Praktyka; wyniki nie opisują tego wprost - wniosek z różnicy ewidencja vs fizyka].
- **Z/do kwarantanny lub strefy zablokowanej**: w Dynamics 365 zlecenie kwarantanny przenosi zapas do osobnego magazynu kwarantanny, a zakończenie zlecenia - z powrotem; dostępna też blokada w bieżącej lokalizacji; w SAP zwolnienie z kontroli jakości to księgowanie ruchu ze stanu "w kontroli jakości" do "swobodnego użytku" [Źródło]. Zwolnienie wymaga elektronicznego zatwierdzenia przez jakość/wyznaczoną osobę; dla wysokiego ryzyka podwójna autoryzacja; twarde flagi blokujące alokację i wymagające autoryzowanej akcji zwolnienia; rekord zdarzenia z powiązaniem do partii/serii i dowodami [Źródło: SG Systems, Racklify, brightpearl].

**(b) Minimalny zestaw danych**
- Kto zlecił, kto wykonał, kiedy; SKU/partia/LPN; ilość; lokalizacja/magazyn źródłowy i docelowy; typ ruchu (MM / między lokalizacjami / kwarantanna / zwolnienie); powód (kod); numer dokumentu MM (jeśli dotyczy); status przed/po; zatwierdzający i czas (dla blokad/zwolnień); skany lokalizacji.

**(c) Obowiązkowe vs konfigurowalne**
- Obowiązkowe: skan źródła i celu; powód (kod) dla ruchu z/do strefy zablokowanej; dokument MM dla zmiany magazynu księgowego; zatwierdzenie osoby uprawnionej dla zwolnienia z kwarantanny. [Propozycja zgodna z praktyką]
- Konfigurowalne: czy ruch wewnątrz magazynu wymaga zlecenia/zgody (np. wysoka wartość, ADR, strefa o ograniczonym dostępie); podwójna autoryzacja zwolnienia; zdjęcie; podpis odbierającego w magazynie docelowym (MM).

**(d) Wyjątki**
- Towaru brak w lokalizacji źródłowej: zlecenie liczenia/korekty; korekta wymaga zatwierdzenia kierownika, przy wartości powyżej progu - drugi zatwierdzający (osoba niezależna od liczącego) [Źródło: segregacja obowiązków, progi Oracle].
- Różnica ilości w MM po stronie docelowej: protokół przyjęcia z kodem rozbieżności (Comarch) i rozstrzygnięcie przez kierownika [Źródło].
- Zła lokalizacja docelowa: ostrzeżenie i potwierdzenie; niezgodny typ strefy - blokada lub zgoda kierownika.
- Próba ruchu zablokowanego zapasu do strefy dostępnej: blokada, tylko przez zwolnienie jakości.

---

## 7. Propozycja reguł zatwierdzeń dla prostego WMS

Rodzaje potwierdzeń: SCAN = skan lokalizacji/etykiety; PIN = imię+PIN (re-autoryzacja, cichy podpis elektroniczny); SIG = podpis odręczny na ekranie; MGR = zatwierdzenie kierownika (inny użytkownik z rolą); 4E = druga osoba (zasada czterech oczu).
Kolumna "Domyślnie": TAK = włączone w domyślnej konfiguracji, opcja = dostępne, wyłączone domyślnie.

| # | Typ zadania | Krok | Potwierdzenie | Domyślnie |
|---|---|---|---|---|
| 1 | Receiving | Zeskanowanie dokumentu dostawy / dopasowanie do ASN/PO | SCAN | TAK |
| 2 | Receiving | Zapis nr rej. ciągnika/naczepy i danych kierowcy (transport zewnętrzny) | wpis + SCAN dokumentu | TAK |
| 3 | Receiving | Numer plomby i jej stan (gdy transport plombowany) | wpis | opcja (TAK dla "plombowany") |
| 4 | Receiving | Zamknięcie odbioru - potwierdzenie przez odbierającego | PIN | TAK |
| 5 | Receiving | Podpis kierowcy na odbiorze | SIG | opcja (TAK dla CMR) |
| 6 | Receiving | Uszkodzenie/brak/nadwyżka - zastrzeżenie (tekst + zdjęcie) | wpis + zdjęcie | TAK (wymuszone przy rozbieżności) |
| 7 | Receiving | Przyjęcie z uszkodzeniem lub bez zamówienia (nieawizowane) | MGR | TAK |
| 8 | Receiving | Utworzenie PZ | PIN | TAK |
| 9 | Quality | Skan pozycji vs ASN (ilość, SKU, partia) | SCAN | TAK |
| 10 | Quality | Rozbieżność ilościowa/jakościowa - kod przyczyny, automatyczna kwarantanna | wpis (kod) | TAK |
| 11 | Quality | Dyspozycja (przyjąć / zwrot / złom / warunkowo) | MGR (jakość) | TAK |
| 12 | Quality | Rozbieżność powyżej progu wartości/%, lub wysoka wartość | 4E + MGR | opcja (próg konfigurowalny) |
| 13 | Quality | Zwolnienie z kwarantanny | MGR (rola jakość) | TAK |
| 14 | Quality | Podwójna autoryzacja zwolnienia (jakość + operacje) | MGR x2 | opcja |
| 15 | Quality | Plan próbkowania AQL na SKU/dostawcę | konfiguracja | opcja |
| 16 | Putaway | Skan lokalizacji docelowej | SCAN | TAK |
| 17 | Putaway | Nadpisanie sugerowanej lokalizacji (w tej samej strefie) | SCAN + kod przyczyny | TAK (ostrzeżenie) |
| 18 | Putaway | Lokalizacja niezgodna z typem strefy/ADR/kwarantanny | blokada lub MGR | TAK (blokada) |
| 19 | Picking | Skan lokalizacji i produktu | SCAN | TAK |
| 20 | Picking | Short pick / zamknięcie braku | PIN + kod; MGR dla zamknięcia | PIN TAK; MGR opcja |
| 21 | Picking | Zgłoszenie uszkodzenia (przeniesienie do strefy zablokowanej) | wpis + zdjęcie; MGR dla korekty | TAK |
| 22 | Packing | Przypisanie SSCC/numeru paczki, skan zawartości | SCAN | TAK |
| 23 | Packing | Kontrola spakowanego zamówienia (re-scan) | SCAN | opcja (TAK dla wysokiej wartości) |
| 24 | Packing | Kontrola przez drugą osobę (wysoka wartość / alkohol / klient wymagający) | 4E (PIN) | opcja |
| 25 | Packing | Lista kontrolna ADR / etykiety zagrożenia | PIN + checklista | TAK dla ADR |
| 26 | Dispatch | Skan wszystkich SSCC do WZ (check ładunku) | SCAN | TAK |
| 27 | Dispatch | Dane kierowcy, nr rejestracyjny (transport zewnętrzny) | wpis | TAK |
| 28 | Dispatch | Numer plomby po zamknięciu | wpis | opcja (TAK dla "plombowany") |
| 29 | Dispatch | Podpis kierowcy na wydaniu (protokół wydania/CMR) | SIG | opcja (TAK dla transportu zewnętrznego) |
| 30 | Dispatch | Zamknięcie WZ/wyjazd - wydający | PIN | TAK |
| 31 | Dispatch | Wysyłka częściowa / zastrzeżenie kierowcy do akceptacji | MGR | TAK |
| 32 | Dispatch | Dokumenty ADR / e-DD przed wyjazdem | wpis + blokada | TAK dla ADR/akcyzy |
| 33 | Przesunięcie (lokalizacje) | Skan źródła i celu | SCAN | TAK |
| 34 | Przesunięcie (lokalizacje) | Ruch z/do strefy zablokowanej/kwarantanny | kod + MGR | TAK |
| 35 | Przesunięcie MM | Wystawienie MM- (źródło) | PIN | TAK |
| 36 | Przesunięcie MM | Przyjęcie MM+ w magazynie docelowym, różnica ilości | PIN; różnica -> MGR | TAK |
| 37 | Korekta stanu | Korekta (RW/PW) powyżej progu | MGR; powyżej wyższego progu 4E | TAK dla MGR, 4E opcja |

Zasady przekrojowe (rekomendacja): (1) zatwierdzający nie może być wykonawcą tego samego kroku (segregacja obowiązków); (2) każde zatwierdzenie zapisuje użytkownika, czas, powód i identyfikator dokumentu; (3) progi (wartość, %) konfigurowalne per magazyn/SKU; (4) wymuszenie "kierowca odmówił podpisu" jako jawny, audytowalny wyjątek, a nie blokada; (5) terminy wynikające z prawa (np. 7 dni na zastrzeżenie dla szkody ukrytej w CMR) jako przypomnienia/zadania.

---

## Luki w researchu (do uzupełnienia)
- Nie pobrano pełnego tekstu ADR 1.4.2.1 / 5.4.1 (sprawdzić na gov.pl / eli.gov.pl).
- Brak źródeł o wymaganiu drugiej osoby dla alkoholu i towarów wysokiej wartości - to polityka firmy/ubezpieczyciela.
- Informacja o JPK_MAG od 2027 i o nowej liście kontrolnej ADR od 24.06.2026 pochodzi z pojedynczych wyników - zweryfikować.
- Kwestie podpisu odręcznego jako formy dowodowej w dokumentach elektronicznych (eIDAS/Kodeks cywilny) nie były badane.

## Źródła (URL)
- https://pomoc.comarch.pl/altum/20225/?p=14950 (Protokoły przyjęć, Comarch Altum)
- https://pro.rp.pl/prawo-w-firmie/art6104011-o-czym-nalezy-pamietac-przy-odbieraniu-dostarczonego-towaru
- https://trans.info/pl/jak-uchronic-sie-przed-odpowiedzialnoscia-za-uszkodzony-ladunek-58d8aa4fbc04fad8688b478f-18993
- https://jus.uio.no/english/services/library/treaties/07/7-02/cmr-consolidated.html (tekst CMR)
- https://www.iru.org/system/files/CMR%20%E2%80%93%20Frequently%20Asked%20Questions.pdf
- https://www.legislation.gov.uk/ukpga/1965/37/schedule/part/5/1991-02-01/data.pdf
- https://www.lexlege.pl/ustawa-o-rachunkowosci/art-21/
- https://ksiegowosc.infor.pl/porady-prawne/24052,Jak-dokumentowac-operacje-magazynowe.html
- https://zpe.gov.pl/a/dokumenty-magazynowe/DVEg9AZni
- https://pomoc.comarch.pl/altum/20225/?p=15146 (Przesunięcia międzymagazynowe)
- https://pomoc.comarch.pl/cee/index.php/documentation/wprowadzenie-procesy-transportowe/
- https://racklify.com/encyclopedia/how-warehouse-managers-should-investigate-and-resolve-a-receiving-discrepancy/
- https://www.process.st/templates/?p=56529
- https://www.mangoapps.com/templates/sop/asn-and-edi-inbound-receiving-sop
- https://docs.infor.com/wms/2026.x/en-us/wmsolh/cxk1612893739168.html (QC sampling)
- https://learn.microsoft.com/hr-hr/dynamics365/supply-chain/inventory/quality-management-for-warehouses-processes
- https://www.qima.com/aql
- https://blog.ansi.org/ansi/iso-2859-1-2026-aql-sampling/
- https://docs.oracle.com/en/cloud/saas/warehouse-management/24d/owmim/putaway-error-messages.html
- https://docs.infor.com/wms/2026.x/en-us/useradminlib/sceputug/yyk1612893795611.html
- https://docs.oracle.com/en/applications/jd-edwards/supply-chain-manufacturing/9.2/eoawm/understanding-putaway-suggestion-confirmation.html
- https://www.microsoft.com/en-us/dynamics-365/blog/?p=43688
- https://www.gs1.org/standards/gs1-logistic-label-guideline
- https://racklify.com/encyclopedia/how-to-implement-sscc-labeling-in-a-warehouse-best-practices/
- https://www.spscommerce.com/community/articles/labeling-for-new-suppliers-gs1-128-sscc-and-where-labels-have-to-go
- https://app.manifest.ly/public/checklists/shipping-checklist
- https://goaudits.com/checklist/vvtt-seal-inspection-checklist/921/54/
- https://www.mangoapps.com/templates/inspections/trailer-seal-verification-pre-departure
- https://cbp.gov/sites/default/files/assets/documents/2022-Apr/CTPAT%20Job%20Aid%20-%2017-Point%20Inspection%20Checklist%20Sample%20-%20October%202021%20%28508%29%20%28002%29.pdf
- https://atsinc.com/blog/carriers/what-to-do-before-leaving-shipper-post-pick-up-checklist
- https://www.fmcsa.dot.gov/regulations/question-3-how-may-motor-carrier-determine-safe-loading-when-shipper-has-loaded-and
- https://www.food-safety.com/articles/12023-shipping-the-last-line-of-defense-for-food-safety
- https://www.gov.pl/static/mi_arch/files/0/1796783/Cz5ADR2017.pdf (ADR, cz. 5)
- https://www.gov.pl/static/mi_arch/files/0/1796783/Cz1ADR2017.pdf (ADR, cz. 1)
- https://eli.gov.pl/eli/DU/2023/891/ogl/pol/pdf (ADR, Dz.U. 2023 poz. 891)
- https://WWW.PIP.GOV.PL/files/126/Dla-pracownikow/530/karta1.pdf
- https://pro.rp.pl/prawo-w-firmie/art6138691-przewoz-chemikaliow-wymaga-szczegolnej-ostroznosci
- https://www.podatki.gov.pl/media/7584/instrukcja-dla-podmiotów-jako-użytkowników-systemu-emcs-pl-2-przemieszczających-wyroby-na-edd-2022.pdf
- https://europa.eu/youreurope/business/taxation/excise-duties-eu/paying-excise-duties/index_pl.htm
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quarantine-orders
- https://help.sap.com/saphelp_470/helpdata/en/c6/f843bb4afa11d182b90000e829fbfe/content.htm
- https://racklify.com/encyclopedia/quarantine-stock-definition-and-warehouse-handling-procedures/
- https://racklify.com/encyclopedia/how-quarantine-and-release-work-in-medical-device-warehousing/
- https://sgsystemsglobal.com/glossary/quarantine-quality-hold-status/
- https://api-docs.brightpearl.com/warehouse/quarantine-release/
- https://docs.oracle.com/en/cloud/saas/warehouse-management/26a/owmol/selection-criteria-button.html (cycle count approval rule)
- https://www.mangoapps.com/templates/inspections/warehouse-cycle-counting-inventory-audit
- https://racklify.com/encyclopedia/when-should-warehouses-use-cycle-counting-for-inventory-adjustments/
