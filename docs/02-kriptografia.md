# Kriptográfiai megoldás

Az alkalmazás kriptográfiai műveleteit a `client/crypto.js` modul végzi, kizárólag a böngésző beépített **WebCrypto API**-jával. Külső kriptográfiai könyvtár nincs, így a megbízhatósági bázis a böngésző implementációja.

## Összefoglaló

| Feladat | Megoldás | Paraméterek |
|---|---|---|
| Kulcscsere | ECDH | P-256 görbe |
| Kulcsleszármaztatás | HKDF-SHA256 | irányonként külön AES kulcs, a kontextusban a két publikus kulcs és az irány |
| Üzenettitkosítás | AES-GCM | 256 bites kulcsok (irányonként külön), 96 bites IV, 128 bites hitelesítő címke |
| Véletlenszám | `crypto.getRandomValues` | a böngésző kriptográfiai véletlengenerátora |
| Ujjlenyomat | SHA-256 | a két publikus kulcsból, 80 bitre csonkolva |
| Jelszótárolás (szerver) | scrypt | 16 bájtos só, 64 bájtos hash, Node alapértelmezett költségparaméterekkel |
| Helyi előzmény (kliens) | PBKDF2-SHA256 és AES-256-GCM | 600 000 iteráció, fiókonként véletlen só, rekordonként új IV |

## Kulcspár és kulcscsere

Minden fiók egy **ECDH kulcspárt** használ (P-256). A privát kulcs `extractable: false` jelzővel jön létre, és csak bitek levezetésére használható (`deriveBits`), ezért a JavaScript kód a bájtjait nem tudja kiolvasni. A böngésző ettől függetlenül el tudja tárolni az IndexedDB-ben (a nem exportálható `CryptoKey` objektum közvetlenül menthető), így a kulcs megmarad az oldal frissítése után is.

A publikus kulcs JWK formában exportálható, és a szerver címtárán keresztül jut el a partnerhez.

A két fél (A és B) ugyanazt a közös titkot kapja:

```
A: ECDH(A privát kulcsa, B publikus kulcsa)  =  titok
B: ECDH(B privát kulcsa, A publikus kulcsa)  =  titok
```

A közös titkot a kliens a `deriveBits` művelettel kapja meg (256 bit), de **nem használja közvetlenül kulcsként**. Egy **HKDF-SHA256** lépésen vezeti át, amely két, egymástól független AES-GCM kulcsot állít elő, **irányonként egyet**:

- **A → B kulcs:** a HKDF `info` mezője `e2ee-chat/v2|A>B`. A titkosításra használja, B visszafejtésre.
- **B → A kulcs:** a HKDF `info` mezője `e2ee-chat/v2|B>A`. B titkosításra használja, A visszafejtésre.

Itt A és B a két fél publikus kulcsának `x.y` sztringje, az `e2ee-chat/v2` pedig a protokoll verziócímkéje. A kulcs így a két fél azonosságához és az irányhoz is kötött. A levezetett kulcsok nem exportálhatók, és a hálózaton csak a két publikus kulcs halad át. A HKDF sója rögzített nulla érték (az RFC 5869 szerint elhagyható), a kontextust az `info` mező adja.

Mivel az identitáskulcsok tartósak, egy beszélgetőpár kulcsai a kulcsok cseréjéig állandóak (nincs forward secrecy, lásd [Korlátok](05-korlatok.md)).

## Üzenet titkosítása

Küldéskor:

1. A tartalom egy JSON objektum: `{"text": "...", "n": 7}`, ahol `n` az üzenet **sorszáma** az adott irányban (1-től növekvő). A sorszám a titkosított részben utazik, így a szerver nem látja és nem tudja átírni. A tartalom lehet szöveges üzenet (`text`), kézbesítési visszaigazolás (`ack`, a visszaigazolt üzenet sorszámával) vagy „ír...” jelzés (`typing`): mind ugyanazzal a kulccsal és ugyanazzal a sorszámozással megy, ezért a szerver nem tud hamis visszaigazolást előállítani, és csak a méretből és az időzítésből tud következtetni arra, hogy melyik típusról van szó.
2. Az üzenethez a kliens **új, véletlen 12 bájtos IV-t** generál.
3. Az AES-GCM a **küldő irányú kulccsal** titkosítja és hitelesíti a tartalmat. A kimenet a titkosított szöveg a hitelesítő címkével együtt.
4. Az `iv` és a `ciphertext` base64 kódolással, JSON-ban megy a szerverre. A számlálót a kliens a küldés **előtt** menti, így egy sorszám sosem használódik kétszer.

Fogadáskor a kliens a **fogadó irányú kulccsal** fejt vissza. Az AES-GCM **hitelesít is**: ha az üzenetet bárki módosította (vagy rossz a kulcs), a visszafejtés `OperationError` hibával meghiúsul, és a kliens ezt jelzi a felhasználónak ahelyett, hogy hibás tartalmat mutatna. Ezután a sorszám ellenőrzése következik:

- ha `n` **nem nagyobb** a legutóbb elfogadottnál, az üzenet ismétlés (újrajátszás gyanúja), a kliens eldobja és jelzi,
- ha `n` **nagyobb a következő várt sorszámnál**, üzenet hiányzik a sorból, a kliens ezt jelzi, az üzenetet pedig elfogadja,
- egyébként az üzenetet elfogadja, és a számlálót frissíti.

A számlálókat a kliens az IndexedDB `counters` tárolójában őrzi, kulcspáronként. Az `epoch` mező a két publikus kulcsból áll, más kulcspárnál a számlálók nulláról indulnak.

A feladó nevét nem a titkosított tartalom hordozza, hanem a `from` mező, amit a szerver a hitelesített munkamenetből tölt ki. A név és az irány a **kulcsleszármaztatásba** van kötve (a HKDF `info` mezőjén át), ezért egy hamisított `from` vagy egy visszatükrözött üzenet visszafejtése sikertelen.

### Mi ellen véd mi

| Támadás | Védelem |
|---|---|
| Üzenet módosítása | AES-GCM hitelesítő címke |
| Üzenet **visszatükrözése** a feladónak | irányonként külön kulcs, a visszafejtés hibával jár |
| Üzenet **újrajátszása** | sorszám, az ismétlés eldobásra kerül |
| Üzenetek **átrendezése, kiesése** | sorszámugrás, a kliens hiányt jelez |
| Üzenetek eldobása vagy késleltetése | nem akadályozható meg (csak észrevehető a sorszámugrásból) |
| **Hamis kézbesítési visszaigazolás** | a visszaigazolás is hitelesített, titkosított üzenet, a szerver nem tudja előállítani |

### Miért új IV minden üzenethez

Az AES-GCM biztonsága megkívánja, hogy ugyanazzal a kulccsal soha ne használjuk kétszer ugyanazt az IV-t. Véletlen 96 bites IV mellett az ütközés valószínűsége elhanyagolható a várható üzenetszám mellett (az NIST ajánlása szerint egy kulccsal legfeljebb 2^32 titkosítás végezhető véletlen IV-vel), egy ilyen méretű alkalmazásnál ez nem jelent gyakorlati korlátot.

## Ujjlenyomat

A kulcsok hitelesítéséhez a kliens a két fél publikus kulcsából **ujjlenyomatot** számol:

1. mindkét kulcsból `x.y` sztringet készít (a JWK koordinátái),
2. a két sztringet rendezi, így mindkét oldalon azonos a sorrend,
3. `|` jellel összefűzi és SHA-256-tal hasheli,
4. az első 10 bájtot (80 bit) hexadecimálisan, négyes csoportokban jeleníti meg (pl. `A1B2 C3D4 E5F6 7890 ABCD`).

Mindkét fél ugyanazt a kódot látja. Ha a kettő eltér, valaki közben kicserélt egy kulcsot. A használatáról a [Kulcskezelés](03-kulcskezeles.md) fejezet szól.

## Jelszavak a szerveren

A szerver soha nem tárol jelszót, csak:

- egy véletlen, 16 bájtos **sót**,
- a jelszóból és a sóból `scrypt`-tel számolt, 64 bájtos **hash**-t.

A belépéskor a szerver újraszámolja a hash-t, és **állandó idejű összehasonlítással** (`timingSafeEqual`) veti össze. Ismeretlen felhasználónévnél is lefut egy ugyanilyen számítás egy előre elkészített álfiókkal, így sem a válasz, sem az idő nem árulja el, hogy létezik-e a név.

A scrypt memóriaigényes függvény, ami drágítja a találgatásos támadást specializált hardveren is.

## A helyi előzmény titkosítása

Az üzenet-előzmény a böngésző IndexedDB-jében van, a `client/vault.js` modul titkosítva tárolja.

- **Kulcs:** belépéskor a kliens a jelszóból **PBKDF2-HMAC-SHA256** függvénnyel (600 000 iteráció, fiókonként véletlen 16 bájtos sóval) egy **AES-256-GCM** kulcsot vezet le. A kulcs nem exportálható, **csak a memóriában él**, kijelentkezéskor vagy a kapcsolat megszakadásakor eldobódik, a lemezre soha nem kerül.
- **Rekordok:** minden üzenet külön rekord, amely a tartalmat (típus, szöveg, időpont, sorszám, állapot) AES-GCM-mel titkosítva tartalmazza, rekordonként új, véletlen IV-vel. A beszélgetés azonosítója a hitelesített kiegészítő adat (AAD), ezért egy rekordot nem lehet észrevétlenül másik beszélgetéshez átmásolni.
- **Ellenőrző blokk:** a fiókhoz egy titkosított, ismert érték tartozik, amellyel a kliens eldönti, hogy a levezetett kulcs jó-e. Ha a helyi előzmény egy korábbi jelszóval készült (például a szerver adatainak törlése és újraregisztráció után), az nem olvasható, a kliens erről figyelmeztet, és új előzményt kezd.
- **Átállás:** az első belépéskor a meglévő, titkosítatlan rekordokat a kliens a helyükön titkosítottra cseréli, így semmi nem vész el.
- **Biztonságos hiba:** ha a kulcs nem áll rendelkezésre, az előzmény nem töltődik be és nem mentődik, a program sosem ír vissza titkosítatlan adatot.

A kulcs erőssége a jelszó erősségétől függ: a profilhoz hozzáférő támadó offline találgathatja a jelszót az ellenőrző blokk ellen, a 600 000 iteráció ezt lassítja. A partnerek nevei és a számlálók a tárolóban továbbra is olvashatók (lásd [Korlátok](05-korlatok.md)).

## Tervezési döntések

| Döntés | Indok |
|---|---|
| WebCrypto, külső könyvtár nélkül | kevesebb támadási felület, nincs függőség, a böngésző natív, optimalizált megvalósítását használjuk |
| P-256 | minden böngésző támogatja, kiforrott, a WebCrypto szabvány része |
| AES-GCM | hitelesített titkosítás: egyszerre ad titkosságot és sértetlenséget |
| Nem exportálható privát kulcs | egy hibás vagy rosszindulatú kódrészlet sem tudja kiolvasni a kulcs bájtjait |
| HKDF és irányonkénti kulcs | a nyers ECDH titkot nem használjuk közvetlenül kulcsként, a két irány külön kulcsot kap, így a visszatükrözött üzenet nem fejthető vissza |
| Sorszám a titkosított tartalomban | az újrajátszás és az átrendezés észrevehető, a szerver pedig nem tudja hamisítani |
| Egy modul (`crypto.js`) | a kriptográfia egy helyen van, jól átlátható |

## Ismert egyszerűsítések

A megoldás tudatosan egyszerű, a megmaradt korlátokat a [Korlátok és továbbfejlesztés](05-korlatok.md) fejezet részletezi:

- A kulcsok tartósak, így nincs **forward secrecy**.
- A feladó és a címzett azonosítója a kulcsleszármaztatásba van kötve, nem az AES-GCM kiegészítő adatába (AAD). A hatás azonos, de az AAD használata a bevettebb megoldás lenne.
- A sorszámok helyi tárolóban vannak, a szerver képes üzeneteket eldobni vagy késleltetni (ezt csak észleljük, megakadályozni nem tudjuk).
