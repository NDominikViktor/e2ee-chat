# e2ee-chat

Végpontok között titkosított (E2EE) webes chat alkalmazás, Messenger-stílusú 1:1 beszélgetésekkel.
Szakdolgozati projekt: *Chat alkalmazás fejlesztése*.

A szerver csak titkosított adatot lát, a titkosítás és a visszafejtés a böngészőben történik.

## Funkciók

- Regisztráció és belépés jelszóval (a szerver csak sózott scrypt hash-t tárol)
- Tartós identitáskulcs böngészőnként, nem exportálható privát kulccsal
- Szerveri publikus kulcs-címtár: minden regisztrált felhasználó látszik, online és offline jelzéssel
- ECDH (P-256) kulcscsere és AES-256-GCM titkosítás (WebCrypto API)
- HKDF-fel levezetett, irányonként külön kulcsok és üzenetsorszámok az újrajátszás és a visszatükrözés ellen
- Kulcs-ujjlenyomat és kulcsváltozás-figyelmeztetés (trust on first use)
- Titkosított offline üzenetsor a szerveren
- Helyi üzenet-előzmény az IndexedDB-ben, a jelszóból levezetett kulccsal titkosítva
- Kézbesítési visszaigazolás (✓/✓✓), „ír...” jelzés, hangjelzés és böngészőértesítés (a szöveg nélkül)
- Szigorú Content-Security-Policy és további biztonsági fejlécek
- Opcionális TLS támogatás (HTTPS és WSS)
- Sebességkorlátozás a belépésre és a regisztrációra, korlátok és lejárat az offline üzenetsorban

## Gyors indítás

Követelmény: Node.js 20 vagy újabb.

```
npm install
npm start
```

Ezután a böngészőben: <http://localhost:3000>. Két ablakkal két fiókot tudsz kipróbálni.

HTTPS-sel (TLS): `npm run start:https` a tanúsítvány beállítása után, lásd a [Futtatás és tesztelés](docs/06-futtatas-es-teszteles.md) fejezetet.

Részletek: [Futtatás és tesztelés](docs/06-futtatas-es-teszteles.md).

## Dokumentáció

| Fejezet | Tartalom |
|---|---|
| [1. Architektúra](docs/01-architektura.md) | komponensek, protokoll, adattárolás, egy üzenet útja |
| [2. Kriptográfiai megoldás](docs/02-kriptografia.md) | algoritmusok, kulcscsere, titkosítás, ujjlenyomat |
| [3. Kulcskezelés és megbízhatóság](docs/03-kulcskezeles.md) | kulcs életútja, címtár, TOFU, kulcsváltozás |
| [4. Fenyegetésmodell](docs/04-fenyegetesmodell.md) | támadók, támadási forgatókönyvek, védelem és maradék kockázat |
| [5. Korlátok és továbbfejlesztés](docs/05-korlatok.md) | ismert korlátok és a javasolt fejlesztések |
| [6. Futtatás és tesztelés](docs/06-futtatas-es-teszteles.md) | telepítés, beállítások, kézi tesztforgatókönyvek |

## Felépítés

```
e2ee-chat/
├── server/
│   └── server.js        # HTTP + WebSocket szerver, fiókok, címtár, útválasztás, üzenetsor
├── client/
│   ├── index.html       # felület
│   ├── style.css
│   ├── client.js        # alkalmazáslogika
│   ├── crypto.js        # kriptográfia (WebCrypto)
│   ├── keystore.js      # IndexedDB nyers elérése: kulcsok, partnerkulcsok, számlálók
│   └── vault.js         # a helyi előzmény titkosítása (jelszóból levezetett kulcs)
├── docs/                # dokumentáció
├── data/                # futásidőben jön létre, nem része a repónak
├── package.json
└── README.md
```

## Biztonsági megjegyzés

A projekt oktatási célú. Éles használat előtt feltétlenül szükséges a HTTPS, és érdemes elolvasni a
[Fenyegetésmodellt](docs/04-fenyegetesmodell.md) és a [Korlátokat](docs/05-korlatok.md): többek között
nincs forward secrecy, és a kliens kódját a szerver szolgálja ki.

## Háttér

A korábbi kutatás és tervezés dokumentációja: <https://NDominikViktor.github.io/szak_gyak/>
