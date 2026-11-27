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

### Visszaigazolás és „ír...” jelzés: tudatos kompromisszum

A kézbesítési visszaigazolás (✓✓) és az „ír...” jelzés **titkosított üzenetként** megy, a szerver a tartalmukat nem látja, és nem tud hamisat előállítani. A **forgalmi mintázatot** viszont látja: egy beérkező üzenet után rövid idővel küldött kis méretű üzenet nagy valószínűséggel visszaigazolás, a gépelés közbeni, rendszeres kis üzenetek pedig „ír...” jelzések. Ezek elárulják, hogy a felhasználó **éppen aktív**, és mikor olvassa a beszélgetést.

Ez a használhatóság és az adatvédelem közötti kompromisszum. Mérséklésként:
- az „ír...” jelzés küldése a felhasználó által **kikapcsolható** (az oldalsávban), és csak online partnernek megy,
- a visszaigazolás csak „a kliens visszafejtette” állapotot jelzi, **olvasási** visszaigazolás („látta”) nincs,
- a böngészőértesítés **csak a feladó nevét** tartalmazza, az üzenet szövegét nem (a lezárt képernyőn megjelenő értesítés különben kiszivárogtatná a tartalmat).

Teljes védelmet a forgalom mintázata ellen csak kitöltés és álüzenetek (cover traffic) adnának, ezt a projekt nem tartalmazza.

## Támadási forgatókönyvek

### 1. Passzív hálózati megfigyelő

- **Védelem:** az üzenetek titkosítottak, a megfigyelő csak `iv` és `ciphertext` mezőket lát.
- **Védelem:** a szerver **TLS-sel** (HTTPS és WSS) is indítható. Ekkor a jelszó, a címzett neve és a teljes forgalom titkosított csatornán megy, a hálózati megfigyelő csak a kapcsolat tényét, az időzítését és a méretét látja. A TLS a kliens kódját is védi az útközbeni módosítás ellen.
- **Maradék kockázat:** TLS nélkül (ez az alapértelmezett fejlesztői mód) a jelszó és a metaadat titkosítatlanul látszik, és a kliens kódját útközben módosítani lehet. Éles használathoz a **TLS kötelező**, ajánlottan fordított proxy (pl. Caddy) mögött, hiteles tanúsítvánnyal. A szerver üzemeltetője a TLS-sel sem veszti el a metaadat-rálátást.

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

- **Védelem:** a bejövő szöveg minden megjelenítési helyen `textContent`-tel kerül az oldalra, `innerHTML` sehol nincs használva, így egy üzenetbe írt `<script>` sima szövegként jelenik meg. Emellett a szerver szigorú **Content-Security-Policy** fejlécet küld: csak a saját forrásból származó script futhat, az inline script és az `eval` tiltott, a kapcsolat csak a saját szerverre épülhet ki.
- **Maradék kockázat:** egy XSS hiba esetén a nem exportálható kulcs bájtjait nem lehetne kiolvasni, de **használni** igen (az oldalon futó kód tud vele titkosítani és visszafejteni). A CSP a kárt korlátozza (például megnehezíti az adatok külső címre küldését), de a hibát nem szünteti meg.

### 6. Jelszótalálgatás

- **Védelem:** scrypt hash sóval, minden sikertelen próbálkozás fél másodperccel késik, egy kapcsolaton 5 sikertelen próba után a szerver bontja a kapcsolatot, a jelszó legalább 8 karakter. Emellett **időablakos korlát** van: 15 percen belül fiókonként 10, IP-címenként 20 sikertelen próba után a szerver a jelszót ellenőrizni sem hajlandó (olcsó elutasítás), és IP-címenként óránként legfeljebb 5 regisztrációt fogad el.
- **Maradék kockázat:** a fiókonkénti korlát lehetővé teszi, hogy egy támadó **kizárja** a jogos felhasználót (zárolási DoS). Az IP-cím szerinti korlát NAT mögött több felhasználót is érinthet, és kevésbé hatékony, ha a támadó sok címről dolgozik (proxyk, botnet). A számlálók memóriában vannak, a szerver újraindításakor nullázódnak. Fordított proxy mögött a `TRUST_PROXY=1` beállítással a szerver a `X-Forwarded-For` fejlécből veszi az IP-címet, ezt csak megbízható proxy mögött szabad bekapcsolni.

### 7. Felhasználónevek kiderítése

- **Védelem:** a belépés rossz névre és rossz jelszóra azonos hibát ad és azonos ideig tart, ismeretlen névnél is lefut egy álszámítás.
- **Maradék kockázat:** a bejelentkezett felhasználók a **teljes felhasználólistát** megkapják (ez a Messenger-szerű névjegyzék ára), és a regisztráció elárulja, hogy egy név foglalt.

### 8. A szerver adatainak kiszivárgása

A `data/users.json` és a `data/queue.json` kiszivárgásakor a támadó csak scrypt hash-eket, publikus kulcsokat és titkosított üzeneteket kap. A hash-ek ellen offline találgatás lehetséges, ezért fontos az erős jelszó.

### 9. Üzenetek módosítása, újrajátszása és visszatükrözése a szerveren

- **Védelem:** az AES-GCM hitelesít, egy módosított üzenet visszafejtése hibával meghiúsul. Az irányonként külön kulcs miatt egy **visszatükrözött** üzenet (amit a szerver a feladónak küld vissza) nem fejthető vissza. A titkosított tartalomban utazó **sorszám** miatt egy **újrajátszott** üzenet észrevehető és eldobásra kerül, az **átrendezés** vagy **kiesés** hiányként jelenik meg. A kliens mindegyikről rendszerüzenetet ír ki. A viselkedés a szerver `DEBUG_TAMPER` tesztkapcsolójával szimulálható (lásd [Futtatás és tesztelés](06-futtatas-es-teszteles.md)).
- **Maradék kockázat:** a szerver az üzeneteket továbbra is **eldobhatja vagy késleltetheti**, ezt a kliens csak a sorszámugrásból veszi észre, a hiányzó üzenet nem áll helyre. Az átrendezett üzenet késve érkező tagja eldobásra kerül.

### 10. Feladó megszemélyesítése

A `from` mezőt a szerver tölti ki a hitelesített munkamenet alapján, a kliens nem tud más nevében üzenni. A tartalom hitelességét a kulcsok adják: az irányonként külön kulcs miatt csak a feladó tud olyan üzenetet készíteni, amelyet a címzett a „feladótól érkező” kulccsal visszafejt. A szerver a `from` mezőt hamisíthatja, de a visszafejtés ilyenkor sikertelen.

### 11. Túlterhelés

- **Védelem:** a WebSocket üzenetek legfeljebb 64 KB-osak, az `iv` és a `ciphertext` mező hossza korlátozott, egy címzett offline üzenetsora legfeljebb 500 elemű, **egy feladó legfeljebb 100 elemet tehet bele**, a 30 napnál régebbi üzenetek lejárnak, a belépési és regisztrációs próbák korlátozottak.
- **Maradék kockázat:** több rosszindulatú felhasználó együtt még megtöltheti egy címzett üzenetsorát (5 feladó × 100 üzenet). Az **online üzenetküldésnek nincs sebességkorlátja**: egy bejelentkezett felhasználó nagy sebességgel küldhet üzeneteket.

### 12. Helyi támadó

- **Védelem:** a privát kulcs nem exportálható, az előzmény pedig **titkosítva** van az IndexedDB-ben egy, a jelszóból levezetett kulccsal, amely csak a memóriában él. A lemezről (profilmásolatból, a böngésző adatmappájából) az üzenetek szövege jelszó nélkül nem olvasható ki.
- **Maradék kockázat:** a titkosítás erőssége a jelszóétól függ (offline találgatás lehetséges, a PBKDF2 lassítja). A partnerek nevei, az üzenetek száma és mérete, a számlálók és a publikus kulcsok **titkosítatlanul** látszanak a tárolóban. A nem exportálható identitáskulcsot a profilhoz hozzáférő támadó a profilon belül használni tudja, és amíg a böngésző nyitva van, a memóriában lévő kulcs és üzenetek is hozzáférhetők. Képernyőzár és lemeztitkosítás továbbra is ajánlott.

### 13. Értesítések

A böngészőértesítés a lezárt képernyőn vagy a megosztott képernyőn is megjelenhet. Ezért az értesítés **csak a feladó nevét** mutatja („kati új üzenetet küldött”), az üzenet szövegét sosem. Az értesítések opcionálisak, a felhasználónak külön engedélyeznie kell őket.

## Összefoglaló

| Fenyegetés | Védettség |
|---|---|
| Üzenetek elolvasása a szerveren | **igen** |
| Üzenetek módosításának észrevétele | **igen** |
| Kulcscsere a szerver által (MITM) | **részben**: ujjlenyomat és TOFU, az első találkozásnál csak ellenőrzéssel |
| Rosszindulatú klienskód a szervertől | **nem** |
| Metaadatok védelme | **nem** |
| Üzenetek újrajátszása és visszatükrözése | **igen**: észrevehető és eldobásra kerül (az eldobás és a késleltetés nem akadályozható meg) |
| Helyi hozzáférés elleni védelem | **részben**: az előzmény titkosított, de a partnernevek látszanak, és az identitáskulcs a profilon belül használható |
| Forward secrecy | **nem** |
