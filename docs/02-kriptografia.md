# Kriptográfiai megoldás

Az alkalmazás kriptográfiai műveleteit a `client/crypto.js` modul végzi, kizárólag a böngésző beépített **WebCrypto API**-jával. Külső kriptográfiai könyvtár nincs, így a megbízhatósági bázis a böngésző implementációja.

## Összefoglaló

| Feladat | Megoldás | Paraméterek |
|---|---|---|
| Kulcscsere | ECDH | P-256 görbe |
| Üzenettitkosítás | AES-GCM | 256 bites kulcs, 96 bites IV, 128 bites hitelesítő címke |
| Véletlenszám | `crypto.getRandomValues` | a böngésző kriptográfiai véletlengenerátora |
| Ujjlenyomat | SHA-256 | a két publikus kulcsból, 80 bitre csonkolva |
| Jelszótárolás (szerver) | scrypt | 16 bájtos só, 64 bájtos hash, Node alapértelmezett költségparaméterekkel |

## Kulcspár és kulcscsere

Minden fiók egy **ECDH kulcspárt** használ (P-256). A privát kulcs `extractable: false` jelzővel jön létre, ezért a JavaScript kód a bájtjait nem tudja kiolvasni. A böngésző ettől függetlenül el tudja tárolni az IndexedDB-ben (a nem exportálható `CryptoKey` objektum közvetlenül menthető), így a kulcs megmarad az oldal frissítése után is.

A publikus kulcs JWK formában exportálható, és a szerver címtárán keresztül jut el a partnerhez.

A két fél (A és B) ugyanazt a közös titkot kapja:

```
A: ECDH(A privát kulcsa, B publikus kulcsa)  =  titok
B: ECDH(B privát kulcsa, A publikus kulcsa)  =  titok
```

A közös titok a WebCrypto `deriveKey` műveletével közvetlenül egy **AES-GCM 256 bites kulccsá** alakul. A kulcs szintén nem exportálható. A kulcs sosem megy át a hálózaton, csak a két publikus kulcs.

Mivel a kulcsok tartósak, egy adott beszélgetőpár minden üzenetre ugyanazt a közös kulcsot használja.

## Üzenet titkosítása

Küldéskor:

1. A tartalom egy JSON objektum: `{"text": "..."}`.
2. Az üzenethez a kliens **új, véletlen 12 bájtos IV-t** generál.
3. Az AES-GCM titkosítja és hitelesíti a tartalmat. A kimenet a titkosított szöveg a hitelesítő címkével együtt.
4. Az `iv` és a `ciphertext` base64 kódolással, JSON-ban megy a szerverre.

Fogadáskor a kliens a partnerhez tartozó közös kulccsal visszafejt. Az AES-GCM **hitelesít is**: ha az üzenetet bárki módosította (vagy rossz a kulcs), a visszafejtés `OperationError` hibával meghiúsul, és a kliens ezt jelzi a felhasználónak ahelyett, hogy hibás tartalmat mutatna.

A feladó nevét nem a titkosított tartalom hordozza, hanem a `from` mező, amit a szerver a hitelesített munkamenetből tölt ki.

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

## Tervezési döntések

| Döntés | Indok |
|---|---|
| WebCrypto, külső könyvtár nélkül | kevesebb támadási felület, nincs függőség, a böngésző natív, optimalizált megvalósítását használjuk |
| P-256 | minden böngésző támogatja, kiforrott, a WebCrypto szabvány része |
| AES-GCM | hitelesített titkosítás: egyszerre ad titkosságot és sértetlenséget |
| Nem exportálható privát kulcs | egy hibás vagy rosszindulatú kódrészlet sem tudja kiolvasni a kulcs bájtjait |
| Egy modul (`crypto.js`) | a kriptográfia egy helyen van, jól átlátható |

## Ismert egyszerűsítések

A megoldás tudatosan egyszerű, ezeket a [Korlátok és továbbfejlesztés](05-korlatok.md) fejezet részletezi:

- Nincs **HKDF** lépés a közös titok és az AES kulcs között.
- A nevek és az irány nem része a hitelesített adatnak (**nincs AAD**).
- A kulcsok tartósak, így nincs **forward secrecy**.
