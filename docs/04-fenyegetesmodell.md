# Fenyegetésmodell

Ez a fejezet azt írja le, **kitől és mitől** véd az alkalmazás, és mi az, amitől nem. A cél nem a tökéletesség bizonygatása, hanem az őszinte határok megrajzolása.

## Védendő értékek

| Érték | Hol van |
|---|---|
| Az üzenetek tartalma | a két kliens között, titkosítva a szerveren át |
| A privát kulcs | csak a felhasználó böngészőjében (IndexedDB, nem exportálható) |
| A jelszó | csak a felhasználó fejében, a szerveren scrypt hash |
| A kulcsok hitelessége | a szerver címtára és a kliens elmentett partnerkulcsai |

## Támadók

| Támadó | Mit tud |
|---|---|
| **Passzív hálózati megfigyelő** | látja a hálózati forgalmat |
| **Kíváncsi szerver** (a protokollt betartja, de figyel) | látja mindent, ami a szerveren átmegy vagy ott tárolódik |
| **Rosszindulatú szerver** | tetszőlegesen módosíthat, eldobhat, újrajátszhat üzeneteket, kicserélhet kulcsokat, és más klienskódot is kiszolgálhat |
| **Rosszindulatú felhasználó** | regisztrálhat, belépéskor és üzenetküldéskor hibás vagy túlméretes adatot küldhet |
| **Helyi támadó** | hozzáfér a felhasználó gépéhez vagy böngészőprofiljához |

## Mit lát a szerver

| A szerver **látja** | A szerver **nem látja** |
|---|---|
| felhasználónevek, ki regisztrált | az üzenetek szövege |
| ki van online, és mikor lépett be/ki | a privát kulcsok |
| **ki kinek ír és mikor** (a `to` mező és az időbélyeg) | a jelszavak (csak a scrypt hash-t) |
| az üzenetek hozzávetőleges hossza (nincs kitöltés) | a helyi előzmény |
| a publikus kulcsok, a titkosított üzenetek (`iv` és `ciphertext`) | |

A **metaadat** (ki, kivel, mikor) tehát látszik. Az E2EE a tartalmat védi, a kapcsolati mintázatot nem.

## Támadási forgatókönyvek

### 1. Passzív hálózati megfigyelő

- **Védelem:** az üzenetek titkosítottak, a megfigyelő csak `iv` és `ciphertext` mezőket lát.
- **Hiányosság:** a fejlesztői környezet sima HTTP/WS-t használ, így a **jelszó titkosítatlanul** megy át a hálózaton, és a megfigyelő a metaadatot is látja. Éles használathoz **HTTPS/WSS kötelező**.

### 2. Kíváncsi szerver

- **Védelem:** a szerver csak titkosított adatot kap. Teszteléskor a `DEBUG_RELAY=1` kapcsolóval ellenőrizhető, hogy a szerver mit lát: a `message` sorokban csak a címzett, az `iv` és a `ciphertext` szerepel.
- **Maradék kockázat:** metaadat (lásd fent).

### 3. Rosszindulatú szerver: kulcscsere (MITM)

A szerver hamis publikus kulcsot adhatna egy partnerről, és így a két fél közé ékelődhetne.

- **Védelem:** az **ujjlenyomat** összehasonlítása más csatornán, és a **kulcsváltozás-figyelmeztetés** (TOFU): ha egy már látott partner kulcsa megváltozik, a beszélgetés zárolódik.
- **Maradék kockázat:** ha a támadás **az első kapcsolatfelvételkor** történik, és a felek nem hasonlítják össze az ujjlenyomatot, a támadás nem tűnik fel. A TOFU az első találkozásnál nem véd, csak az ujjlenyomat-ellenőrzés.

### 4. Rosszindulatú szerver: rosszindulatú klienskód

A böngészős kliens kódját **ugyanaz a szerver szolgálja ki**, amely ellen a titkosítás védeni hivatott. Egy rosszindulatú szerver olyan JavaScriptet is küldhet, amely a titkosítás előtt elküldi neki az üzeneteket.

- **Védelem:** nincs. Ez a **webes E2EE alkalmazások alapvető korlátja**, és nem az alkalmazás hibája.
- **Lehetséges enyhítés:** telepített (nem a szerverről betöltött) kliens, böngészőbővítmény vagy aláírt kód, ellenőrizhető build. A projekt jelenleg nem tartalmaz ilyet.

Ez a legfontosabb korlát, és a szakdolgozatban nyíltan ki kell mondani: a szerver a **tartalom** szempontjából csak akkor tekinthető nem megbízhatónak, ha a kliens kódja nem tőle jön.

### 5. Kódbeszúrás (XSS)

- **Védelem:** a bejövő szöveg minden megjelenítési helyen `textContent`-tel kerül az oldalra, `innerHTML` sehol nincs használva, így egy üzenetbe írt `<script>` sima szövegként jelenik meg.
- **Maradék kockázat:** egy XSS hiba esetén a nem exportálható kulcs bájtjait nem lehetne kiolvasni, de **használni** igen (az oldalon futó kód tud vele titkosítani és visszafejteni). Content-Security-Policy fejléc még nincs beállítva.

### 6. Jelszótalálgatás

- **Védelem:** scrypt hash sóval, minden sikertelen próbálkozás fél másodperccel késik, egy kapcsolaton 5 sikertelen próba után a szerver bontja a kapcsolatot, a jelszó legalább 8 karakter.
- **Maradék kockázat:** a korlát **kapcsolatonként** érvényes, a támadó újra tud csatlakozni. Fiókra vagy IP-címre vonatkozó korlátozás nincs.

### 7. Felhasználónevek kiderítése

- **Védelem:** a belépés rossz névre és rossz jelszóra azonos hibát ad és azonos ideig tart, ismeretlen névnél is lefut egy álszámítás.
- **Maradék kockázat:** a bejelentkezett felhasználók a **teljes felhasználólistát** megkapják (ez a Messenger-szerű névjegyzék ára), és a regisztráció elárulja, hogy egy név foglalt.

### 8. A szerver adatainak kiszivárgása

A `data/users.json` és a `data/queue.json` kiszivárgásakor a támadó csak scrypt hash-eket, publikus kulcsokat és titkosított üzeneteket kap. A hash-ek ellen offline találgatás lehetséges, ezért fontos az erős jelszó.

### 9. Üzenetek módosítása a szerveren

- **Védelem:** az AES-GCM hitelesít, egy módosított üzenet visszafejtése hibával meghiúsul, a kliens jelzi.
- **Maradék kockázat:** a szerver az üzeneteket **eldobhatja, újrajátszhatja, átrendezheti, sőt visszatükrözheti** a feladónak (lásd a [Korlátokat](05-korlatok.md)).

### 10. Feladó megszemélyesítése

A `from` mezőt a szerver tölti ki a hitelesített munkamenet alapján, a kliens nem tud más nevében üzenni. A tartalom hitelességét a közös kulcs adja (csak a két fél ismeri). Rosszindulatú szerver ellen ez a hitelesítés nem teljes.

### 11. Túlterhelés

- **Védelem:** a WebSocket üzenetek legfeljebb 64 KB-osak, az `iv` és a `ciphertext` mező hossza korlátozott, egy címzett offline üzenetsora legfeljebb 500 elemű, a belépési próbák lassítottak.
- **Maradék kockázat:** egy rosszindulatú felhasználó **megtöltheti más felhasználó üzenetsorát**, így a címzettnek szánt további offline üzenetek elutasításra kerülnek.

### 12. Helyi támadó

- **Védelem:** a privát kulcs nem exportálható.
- **Maradék kockázat:** a helyi előzmény **titkosítatlanul** van az IndexedDB-ben, a böngészőprofilhoz hozzáférő támadó elolvashatja. A kulcsot is tudja használni a profilon belül. Képernyőzár és lemeztitkosítás ajánlott.

## Összefoglaló

| Fenyegetés | Védettség |
|---|---|
| Üzenetek elolvasása a szerveren | **igen** |
| Üzenetek módosításának észrevétele | **igen** |
| Kulcscsere a szerver által (MITM) | **részben**: ujjlenyomat és TOFU, az első találkozásnál csak ellenőrzéssel |
| Rosszindulatú klienskód a szervertől | **nem** |
| Metaadatok védelme | **nem** |
| Üzenetek újrajátszása és visszatükrözése | **nem** |
| Helyi hozzáférés elleni védelem | **részben** |
| Forward secrecy | **nem** |
