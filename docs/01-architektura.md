# Architektúra

## Áttekintés

Az alkalmazás egy böngészős, végpontok között titkosított (E2EE) 1:1 chat. Három részből áll:

- **Szerver** (`server/server.js`): Node.js, statikus fájlokat szolgál ki, és WebSocketen keresztül hitelesíti a felhasználókat, tárolja a publikus kulcsokat, továbbítja a titkosított üzeneteket, és eltárolja azokat, amelyek címzettje éppen offline.
- **Kliens** (`client/`): böngészőben futó, build lépés nélküli JavaScript (ES modulok). Itt történik a kulcsgenerálás, a titkosítás és a visszafejtés.
- **Tárolók**: a szerver oldalon két JSON fájl (`data/`), a kliens oldalon az IndexedDB.

A tervezés alapelve: **a szerver nem megbízható közvetítő**. Sosem kap privát kulcsot és sosem lát titkosítatlan üzenetet, csak azt tudja, ki kinek írt és mikor.

```mermaid
flowchart LR
  subgraph A["Kliens (böngésző)"]
    UI["client.js + index.html"]
    CR["crypto.js (WebCrypto)"]
    KS["keystore.js"]
    IDB[("IndexedDB: identities, peers, messages")]
    UI --> CR
    UI --> KS --> IDB
  end
  subgraph S["Szerver (Node.js)"]
    HTTP["HTTP: statikus fájlok"]
    WS["WebSocket: hitelesítés, címtár, útválasztás"]
    DATA[("data/users.json, data/queue.json")]
    WS --> DATA
  end
  UI <-->|"WebSocket (JSON)"| WS
  HTTP -->|"client/ fájlok"| UI
```

## Komponensek

| Fájl | Szerep |
|---|---|
| `server/server.js` | HTTP fájlkiszolgálás, regisztráció és belépés, publikus kulcs-címtár, üzenet-útválasztás, offline üzenetsor |
| `client/index.html`, `client/style.css` | Felület: belépő képernyő, névjegyzék, beszélgetés |
| `client/client.js` | Alkalmazáslogika: kapcsolat, címtár, beszélgetések, küldés és fogadás |
| `client/crypto.js` | Az összes kriptográfiai művelet egy helyen (WebCrypto) |
| `client/keystore.js` | Az IndexedDB nyers elérése: identitáskulcs, partnerkulcsok, üzenetszámlálók, a helyi titkosítás sója, előzmény-rekordok |
| `client/vault.js` | A helyi előzmény titkosítása: a jelszóból levezetett kulcs kezelése, rekordok titkosítása és visszafejtése |

A `crypto.js` szándékosan külön modul: a titkosítási kód egy helyen van, jól átlátható és külön tesztelhető.

## A szerver feladatai

1. **Statikus fájlok** kiszolgálása a `client/` mappából. A kért útvonalat a szerver feloldja, és elutasítja, ha az a `client/` mappán kívülre mutat (path traversal elleni védelem). A válaszokhoz biztonsági fejlécek (köztük szigorú Content-Security-Policy) kerülnek.
2. **Regisztráció és belépés** jelszóval. A jelszóból csak sózott scrypt hash kerül tárolásra.
3. **Publikus kulcs-címtár**: minden fiókhoz egy publikus kulcs tartozik, amit a kliens belépés után tölt fel. A szerver minden be- és kilépésnél, valamint kulcsfeltöltésnél kiküldi a teljes címtárat a bejelentkezett felhasználóknak.
4. **Útválasztás**: a titkosított üzenetet a címzettnek továbbítja. A `from` és az `ts` (időbélyeg) mezőt a szerver tölti ki a hitelesített munkamenet alapján, a kliens nem tud más nevében üzenni.
5. **Offline üzenetsor**: ha a címzett nincs online, az üzenet a `data/queue.json` fájlba kerül, és a címzett belépésekor kézbesítésre kerül, majd törlődik.

Amit a szerver **nem** csinál: nem fejt vissza semmit, nem tárol privát kulcsot, és az üzenet `iv` és `ciphertext` mezőihez csak hosszkorlátozás erejéig nyúl.

## A kliens feladatai

- Belépés után betölti a fiók identitáskulcsát az IndexedDB-ből (vagy újat generál), és feltölti a publikus részét a szerverre.
- A névjegyzék a szerver címtárából épül: minden regisztrált felhasználó látszik, online és offline jelzéssel.
- Beszélgetés megnyitásakor a partner publikus kulcsából két, irányonkénti kulcsot vezet le, ellenőrzi a kulcsot a korábban elmentettel (lásd [Kulcskezelés](03-kulcskezeles.md)), és betölti a helyi előzményt.
- Értesít az új üzenetről: hangjelzés, olvasatlan számláló a fül címében, és (ha a felhasználó engedélyezte) böngészőértesítés, amely csak a feladó nevét tartalmazza.
- Küldéskor sorszámot fűz az üzenethez és titkosít, fogadáskor visszafejt, ellenőrzi a sorszámot (újrajátszás és visszatükrözés ellen), és a szöveget elmenti az előzménybe.

## Kommunikációs protokoll

Minden üzenet egy JSON objektum a WebSocketen, a `type` mező határozza meg a típusát.

**Kliens → szerver**

| `type` | Mezők | Jelentés |
|---|---|---|
| `register` | `name`, `password` | Új fiók létrehozása, sikeres esetben egyben belépés is |
| `login` | `name`, `password` | Belépés meglévő fiókkal |
| `publish-key` | `key` (JWK) | A saját publikus kulcs feltöltése a címtárba |
| `message` | `to`, `iv`, `ciphertext` | Titkosított üzenet egy felhasználónak |

**Szerver → kliens**

| `type` | Mezők | Jelentés |
|---|---|---|
| `login-ok` | `name` | Sikeres belépés |
| `login-error` | `reason` | `invalid`, `taken`, `weak-password`, `bad-credentials`, `already-online` |
| `key-ok`, `key-error` | `reason` (hiba esetén) | A kulcsfeltöltés eredménye |
| `users` | `users: [{name, online, key}]` | A teljes címtár |
| `message` | `from`, `iv`, `ciphertext`, `ts` | Érkező titkosított üzenet |
| `delivery-error` | `to`, `reason` | `unknown` (nincs ilyen fiók) vagy `queue-full` (a címzett üzenetsora megtelt) |

### A titkosított tartalom típusai

A szerver számára minden forgalom egyformán `message` típusú, titkosított üzenet. A titkosított tartalom azonban háromféle lehet, és mindhárom ugyanazt az utat járja (ugyanaz a kulcs, ugyanaz a sorszámozás):

| Tartalom (titkosítva) | Jelentés |
|---|---|
| `{"text": "...", "n": 7}` | szöveges üzenet |
| `{"ack": 7, "n": 8}` | **kézbesítési visszaigazolás**: a partner kliense visszafejtette a 7. sorszámú üzenetet |
| `{"typing": true, "n": 9}` | „ír...” jelzés |

A feladó a visszaigazolás után az üzenet mellett ✓✓ jelzést mutat (✓: elküldve). Mivel a visszaigazolás hitelesített, titkosított üzenet, a szerver nem tud hamis „megérkezett” jelzést előállítani.

A felület beállításai (hangjelzés, „ír...” jelzés küldése) a böngésző `localStorage`-ában tárolódnak, csak az adott böngészőre vonatkoznak.

## Egy üzenet útja

```mermaid
sequenceDiagram
  participant K as Kati böngészője
  participant S as Szerver
  participant P as Péter böngészője
  K->>S: login (név, jelszó)
  S-->>K: login-ok
  K->>S: publish-key (publikus kulcs)
  S-->>K: key-ok
  S-->>K: users (címtár a kulcsokkal)
  Note over K: kulcsok levezetése Péter publikus kulcsából (ECDH és HKDF)
  K->>S: message (to, iv, ciphertext)
  alt Péter online
    S->>P: message (from, iv, ciphertext, ts)
    Note over P: kulcsok levezetése, visszafejtés, sorszám ellenőrzése
  else Péter offline
    S->>S: mentés a data/queue.json fájlba
    Note over S,P: belépéskor a szerver kézbesíti az üzenetet
  end
```

Az offline eset lényege, hogy a közös kulcs levezetéséhez elég a partner **publikus kulcsa**, amit a szerver a címtárban őriz. A partnernek nem kell online lennie.

## Adattárolás

**Szerver** (`data/`, a `.gitignore` miatt nem kerül a verziókezelésbe)

| Fájl | Tartalom |
|---|---|
| `users.json` | Fiókonként: `name`, `salt`, `hash` (scrypt), `publicKey` (nyilvános JWK) |
| `queue.json` | Címzettenként a várakozó üzenetek: `from`, `iv`, `ciphertext`, `ts` |

A fájlokat a szerver ideiglenes fájlba írva, majd átnevezéssel menti (`rename`), így egy megszakadt írás nem rontja el a meglévő adatot. Az írások sorba vannak állítva.

**Kliens** (IndexedDB, adatbázis: `e2ee-chat`)

| Tároló | Kulcs | Tartalom |
|---|---|---|
| `identities` | fiók neve | A saját kulcspár (nem exportálható privát kulccsal) és a publikus JWK |
| `peers` | `saját név\|partner neve` | A partner első alkalommal látott publikus kulcsa (`x`, `y`) |
| `messages` | automatikus `id`, index: `conv` | **Titkosított** előzmény-rekordok: `conv` (beszélgetés azonosítója), `v`, `iv`, `data`. A tartalom (típus, szöveg, időpont, sorszám, állapot) AES-GCM-mel titkosított |
| `vault` | fiók neve | A helyi titkosításhoz: a jelszóból kulcsot levezető só és egy ellenőrző blokk |
| `counters` | `saját név\|partner neve` | Az üzenetek sorszámlálói: `epoch`, `sent`, `received` |

## Technológiák

- Node.js 20+ (ES modulok), a `ws` csomag a WebSockethez, minden más beépített modul.
- Böngészőben a WebCrypto API és az IndexedDB, külső kriptográfiai könyvtár nélkül.
- Nincs build lépés és nincs keretrendszer a kliensben: a forráskód közvetlenül fut, így könnyen áttekinthető és ellenőrizhető.
