# Korlátok és továbbfejlesztés

Az alkalmazás egy működő, de tudatosan egyszerű megvalósítás. Ez a fejezet felsorolja, mit nem tud, mi ennek a hatása, és hogyan lehetne javítani. A tételek a súlyuk szerinti sorrendben szerepelnek.

## Biztonsági korlátok

### 1. Nincs forward secrecy és post-compromise security

**Mi a helyzet:** az identitáskulcs tartós, ezért egy beszélgetőpár minden üzenetéhez **ugyanaz a közös kulcs** tartozik.

**Hatás:** ha valaki egyszer megszerzi egy fél privát kulcsát, **visszamenőleg minden** rögzített üzenetet visszafejthet, és a jövőbelieket is.

**Javítás:** a kulcsok folyamatos forgatása, a Signal **Double Ratchet** protokollja szerint, ephemeral kulcsokkal és kulcsleszármaztatási lánccal. Ez a legfontosabb továbbfejlesztési irány, és egy önálló fejezetet is megérdemel a szakdolgozatban.

### 2. Üzenetek újrajátszása és visszatükrözése

**Mi a helyzet:** a két irány ugyanazt a kulcsot használja, és az üzenet hitelesített adata csak a tartalom, nem a feladó, a címzett vagy egy sorszám.

**Hatás:** egy rosszindulatú szerver
- **újrajátszhat** egy régi üzenetet,
- **átrendezheti** vagy **eldobhatja** az üzeneteket,
- a feladó saját üzenetét **visszaküldheti neki**, mintha a partnere írta volna (mivel ugyanaz a kulcs, a visszafejtés sikerül).

**Javítás:** a feladó és a címzett nevét a hitelesített kiegészítő adatba (**AAD**) tenni, és üzenetenként növekvő sorszámot használni, amelyet a fogadó ellenőriz.

### 3. Nincs HKDF a kulcsleszármaztatásban

**Mi a helyzet:** a közös ECDH titok közvetlenül lesz AES kulccsá.

**Hatás:** nem veszélyezteti a jelenlegi működést, de a bevett gyakorlat szerint a nyers titkot egy kulcsleszármaztató függvényen (**HKDF**) kell átvezetni, ami a két fél azonosítóit és egy kontextus-címkét is felhasználhat.

**Javítás:** HKDF-SHA256 lépés a `deriveSharedKey`-ben, külön kulcs minden irányhoz.

### 4. A kliens kódját a szerver szolgálja ki

**Mi a helyzet:** egy rosszindulatú szerver olyan JavaScriptet küldhet, amely kiszivárogtatja az üzeneteket.

**Hatás:** a szerver a tartalom szempontjából csak akkor nem megbízható, ha a kliens kódja máshonnan jön. Ez minden webes E2EE alkalmazás alapvető korlátja.

**Javítás:** telepített kliens (asztali vagy mobilalkalmazás), böngészőbővítmény, vagy ellenőrizhető, aláírt kód.

### 5. A helyi előzmény titkosítatlan

**Mi a helyzet:** az IndexedDB-ben a visszafejtett szöveg van.

**Hatás:** a géphez és a böngészőprofilhoz hozzáférő támadó elolvashatja.

**Javítás:** az előzmény titkosítása egy, a jelszóból levezetett kulccsal (pl. PBKDF2 vagy scrypt/Argon2 és AES-GCM). Ehhez a kulcsot a belépéskor kell létrehozni, és nem szabad tárolni.

### 6. Nincs HTTPS

**Mi a helyzet:** a fejlesztői szerver sima HTTP-n és WS-en fut.

**Hatás:** a jelszó és a metaadat a hálózaton titkosítatlanul látszik, és a kliens kódját útközben is módosíthatnák.

**Javítás:** TLS (HTTPS és WSS), például egy fordított proxy mögött. Éles használathoz kötelező. A WebCrypto amúgy is csak biztonságos környezetben (`https` vagy `localhost`) érhető el.

### 7. Metaadat

**Mi a helyzet:** a szerver látja, ki kinek ír és mikor, valamint az üzenetek hozzávetőleges méretét.

**Javítás:** üzenetek kitöltése (padding) rögzített méretre; a kapcsolati minta elrejtése (pl. sealed sender, mix hálózat) jóval összetettebb.

### 8. Védekezés a találgatás és a túlterhelés ellen

**Mi a helyzet:** a belépési korlát csak kapcsolatonként érvényes, és egy felhasználó megtöltheti másét offline üzenetsorát.

**Javítás:** fiókonkénti és IP-cím alapú korlátozás, zárolás időablakkal, az üzenetsor korlátozása feladónként, a régi üzenetek lejárata.

## Funkcionális korlátok

| Hiányzik | Hatás | Lehetséges megoldás |
|---|---|---|
| **Több eszköz** | a kulcs egy böngészőhöz kötött, új böngészőből belépve új kulcs készül, amit a partnerek kulcsváltozásként látnak, a régi offline üzenetek elvesznek | eszközönkénti kulcsok, kulcs-szinkronizálás |
| **Kulcs-helyreállítás** | a böngészőadat törlése után a privát kulcs és az előzmény elvész | titkosított kulcs-biztonsági mentés |
| **Csoportos chat** | csak 1:1 beszélgetés van | csoportkulcs-kezelés (Sender Keys vagy MLS protokoll) |
| **Elveszett üzenetek kulcsváltozáskor** | a zárolt állapotban érkező üzenet nem fejthető vissza és nem kerül mentésre, elfogadás után sem áll helyre | a nyers üzenet megőrzése az elfogadásig |
| **Kézbesítési visszaigazolás** | ha a kapcsolat kézbesítés közben szakad meg, az üzenet elveszhet; a feladó nem tudja, megérkezett-e | visszaigazolás (ack) és újraküldés |
| **Jelszó- és fiókkezelés** | nincs jelszócsere, fiók törlése és kijelentkezési gomb | fiókkezelő felület |
| **Munkamenetek** | a kapcsolat egyben a munkamenet, nincs munkamenet-token | token alapú munkamenet |
| **Adatbázis** | a fiókok és az üzenetsor JSON fájlban vannak, nincs egyidejű elérés kezelése, nincs lejárat | adatbázis (pl. SQLite) |
| **Üzenetek törlése a másik oldalon** | az előzmény törlése csak a saját böngészőre vonatkozik | törlési kérés a partnernek |

## Javasolt továbbfejlesztési sorrend

1. HTTPS/WSS beállítása.
2. AAD és sorszámok az újrajátszás és a visszatükrözés ellen, HKDF.
3. A helyi előzmény titkosítása.
4. Védekezés a találgatás és a túlterhelés ellen.
5. Double Ratchet a forward secrecy-hez.
6. Csoportos chat.
