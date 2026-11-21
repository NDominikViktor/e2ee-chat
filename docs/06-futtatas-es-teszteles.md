# Futtatás és tesztelés

## Követelmények

- Node.js 20 vagy újabb (`node -v`)
- Modern böngésző (Chrome, Edge, Firefox), a WebCrypto és az IndexedDB támogatásával
- A WebCrypto csak biztonságos környezetben érhető el: a `localhost` annak számít, más gépről sima HTTP-n elérve a titkosítás nem működik

## Telepítés és indítás

```
git clone https://github.com/NDominikViktor/e2ee-chat.git
cd e2ee-chat
npm install
npm start
```

A szerver ezt írja ki: `Szerver fut: http://localhost:3000 (N fiók betöltve)`. Ezután a böngészőben a `http://localhost:3000` címen az alkalmazás megnyílik.

### Beállítások

| Környezeti változó | Hatás |
|---|---|
| `PORT` | a szerver portja (alapértelmezett: `3000`) |
| `DEBUG_RELAY=1` | a szerver kiírja a konzolra, milyen üzenetet lát (tesztelési célra: így igazolható, hogy csak titkosított adat halad át rajta) |
| `DEBUG_TAMPER=replay` vagy `reflect` | csak teszteléshez: a szerver rosszindulatú viselkedést szimulál (az üzenetet megismétli, illetve visszaküldi a feladónak) |

Windows parancssorban (a `1` és a `&&` között ne legyen szóköz):

```
set DEBUG_RELAY=1&& npm start
```

Linux és macOS alatt:

```
DEBUG_RELAY=1 npm start
```

### Adatok

A szerver a `data/` mappába ír (létrehozza, ha nincs):

- `data/users.json`: fiókok (scrypt hash, publikus kulcs)
- `data/queue.json`: az offline üzenetek, titkosítva

A mappa a `.gitignore` miatt nem kerül a verziókezelésbe. Egy tiszta lappal induláshoz állítsd le a szervert és töröld a `data/` mappát. A böngészőoldali adatokat (identitáskulcs, partnerkulcsok, előzmény) az F12 → Application → IndexedDB → `e2ee-chat` alatt lehet törölni.

## Kézi tesztforgatókönyvek

Két fiókhoz nyiss két böngészőablakot (vagy egy normál és egy inkognitó ablakot) a `http://localhost:3000` címen. Ugyanabban a böngészőben két fiók is működik, a kulcsok és az előzmény fiókonként külön tárolódnak.

| # | Teszt | Várt eredmény |
|---|---|---|
| 1 | Regisztráció rövid jelszóval (8 karakternél kevesebb) | „A jelszó legalább 8 karakter legyen.” |
| 2 | Regisztráció, majd belépés ugyanazzal a fiókkal másik ablakban | az első ablakban sikeres, a másodikban „Ez a fiók már be van lépve.” |
| 3 | Belépés rossz jelszóval | „Hibás név vagy jelszó.”; 5 sikertelen próba után a kapcsolat bontásra kerül |
| 4 | Két fiók belép, az egyik megnyitja a másikkal a beszélgetést | 🔒 jelzés, **azonos ujjlenyomat** mindkét oldalon |
| 5 | Üzenetváltás oda-vissza | az üzenetek időponttal megjelennek mindkét oldalon |
| 6 | A harmadik fiók ír az elsőnek, miközben az mással beszélget | olvasatlan számláló jelenik meg a névjegyzékben |
| 7 | A címzett kilép, a másik fél ír neki | az üzenet bekerül a `data/queue.json`-ba, **olvasható szöveg nélkül** |
| 8 | A címzett újra belép | az üzenetek megérkeznek, a `queue.json` kiürül |
| 9 | Az oldal frissítése belépés után | az ujjlenyomat **ugyanaz marad**, a korábbi üzenetek az előzményből visszatöltődnek |
| 10 | A partner identitásának törlése (F12 → Application → IndexedDB → `identities`), majd újbóli belépése | a másik oldalon **⚠️ kulcsváltozás-figyelmeztetés** jelenik meg, a küldés tiltott; elfogadás után a beszélgetés újra működik |
| 11 | „Előzmények törlése” gomb | a beszélgetés kiürül (csak a saját oldalon, a partneré nem változik) |
| 12 | A szerver indítása `DEBUG_RELAY=1` kapcsolóval, majd üzenetküldés | a szerver konzolján csak `to`, `iv` és `ciphertext` látszik, az üzenet szövege nem |
| 13 | A szerver indítása `DEBUG_TAMPER=replay` kapcsolóval (Windows: `set DEBUG_TAMPER=replay&& npm start`), majd üzenetküldés | a fogadónál az üzenet egyszer jelenik meg, alatta rendszerüzenet az újrajátszás gyanújáról |
| 14 | A szerver indítása `DEBUG_TAMPER=reflect` kapcsolóval, majd üzenetküldés | a feladónál a saját üzenete alatt megjelenik: „Egy üzenetet nem sikerült visszafejteni.” |
| 15 | Üzenetküldés két online fél között | a feladó üzenete mellett ✓, rövid idő múlva ✓✓ |
| 16 | Üzenetküldés offline partnernek, majd a partner belépése | az üzenet ✓ marad, belépés után ✓✓-ra vált; frissítés után az állapot megmarad |
| 17 | A partner ablaka háttérben, új üzenet érkezik | hangjelzés, `(1) E2EE Chat` a fül címében, és (engedély esetén) értesítés a feladó nevével, szöveg nélkül |
| 18 | Gépelés közben, bekapcsolt „Ír...” jelzéssel | a partnernél „NÉV ír...” jelenik meg, az üzenet elküldésekor vagy néhány másodperc után eltűnik; kikapcsolva nem jelenik meg |
| 19 | A válaszfejlécek ellenőrzése (F12 → Network → a `localhost` kérés → Headers) | a `Content-Security-Policy` és a többi biztonsági fejléc szerepel |
| 20 | A konzolban: `document.body.innerHTML += '<img src=x onerror=alert(1)>'` | a CSP megtagadja a beépített eseménykezelő futtatását, az `alert` nem jelenik meg, a konzolon CSP-hiba látszik |
| 21 | Belépés után F12 → Application → IndexedDB → `e2ee-chat` → `messages` | a rekordokban csak `conv`, `v`, `iv` és `data` mező van, olvasható szöveg nincs |
| 22 | Az oldal frissítése, újbóli belépés | a korábbi üzenetek visszatöltődnek (a kulcs a jelszóból készül, belépéskor kb. egy másodperc a levezetés) |
| 23 | Egy régi, titkosítatlan előzménnyel rendelkező fiók első belépése | az előzmény megmarad, és titkosított formára íródik át |

## Képernyőképek a dokumentációhoz

A dolgozathoz jól használható bizonyítékok:

- a **szerver konzolja** `DEBUG_RELAY=1` mellett (7. és 12. teszt): a szerver csak titkosított adatot lát,
- a **`data/queue.json`** tartalma (7. teszt),
- a **kulcsváltozás-figyelmeztetés** (10. teszt),
- a beszélgetés tetején lévő **ujjlenyomat** mindkét oldalon (4. teszt),
- az **újrajátszás és a visszatükrözés** észlelése (13. és 14. teszt),
- a **kézbesítési pipák** (15. és 16. teszt),
- a **CSP-hiba** a konzolon (20. teszt),
- a **titkosított `messages` tároló** az IndexedDB-ben (21. teszt).

## Gyakori hibák

| Hiba | Ok és megoldás |
|---|---|
| `EADDRINUSE: address already in use :::3000` | a 3000-es porton már fut egy szerver; állítsd le (Ctrl+C a másik terminálban), vagy használj másik portot (`set PORT=3001&& npm start`) |
| `Identifier ... has already been declared` a böngésző konzolján | egy függvény kétszer került a fájlba; keress rá a névre, és hagyd meg az egyiket |
| A módosítás nem látszik a böngészőben | kemény frissítés: Ctrl+Shift+R |
| `crypto.subtle` nem definiált | az oldal nem `localhost`-on vagy HTTPS-en fut |
| A beszélgetés „Nincs kulcs” státuszú | a partner még nem lépett be a mostani verzióval, ezért nincs feltöltött publikus kulcsa |
| A régi `queue.json` üzenetei nem fejthetők vissza | a kulcsséma megváltozott (irányonkénti kulcsok); töröld a `data/queue.json` fájlt |
| Belépéskor figyelmeztetés, hogy a helyi előzmény nem olvasható | az előzmény egy korábbi jelszóval készült (például a `data/` törlése és újraregisztráció után); új előzmény indul, a régi nem állítható vissza |
