# Korlátok és továbbfejlesztés

Az alkalmazás egy működő, de tudatosan egyszerű megvalósítás. Ez a fejezet felsorolja, mit nem tud, mi ennek a hatása, és hogyan lehetne javítani. A tételek a súlyuk szerinti sorrendben szerepelnek. A fejezet végén külön szerepel a két korlát, amelyet a fejlesztés során azonosítottunk és meg is oldottunk.

## Biztonsági korlátok

### 1. Nincs forward secrecy és post-compromise security

**Mi a helyzet:** az identitáskulcs tartós, ezért egy beszélgetőpár kulcsai a kulcsok cseréjéig állandóak.

**Hatás:** ha valaki egyszer megszerzi egy fél privát kulcsát, **visszamenőleg minden** rögzített üzenetet visszafejthet, és a jövőbelieket is.

**Javítás:** a kulcsok folyamatos forgatása, a Signal **Double Ratchet** protokollja szerint, ephemeral kulcsokkal és kulcsleszármaztatási lánccal. Ez a legfontosabb továbbfejlesztési irány, és egy önálló fejezetet is megérdemel a szakdolgozatban.

### 2. A kliens kódját a szerver szolgálja ki

**Mi a helyzet:** egy rosszindulatú szerver olyan JavaScriptet küldhet, amely kiszivárogtatja az üzeneteket.

**Hatás:** a szerver a tartalom szempontjából csak akkor nem megbízható, ha a kliens kódja máshonnan jön. Ez minden webes E2EE alkalmazás alapvető korlátja.

**Javítás:** telepített kliens (asztali vagy mobilalkalmazás), böngészőbővítmény, vagy ellenőrizhető, aláírt kód.

### 3. A helyi tároló védelme részleges

**Mi a helyzet:** az előzmény tartalma titkosított (lásd lent), de a tároló más adatai nem:
- a partnerek nevei a `peers` és a `counters` tárolók kulcsaiban és a rekordok beszélgetés-azonosítójában olvashatók,
- az üzenetek száma és mérete látszik,
- az identitáskulcs nem exportálható, de a profilon belül használható.

**Hatás:** a profilhoz hozzáférő támadó megtudhatja, ki kivel beszélgetett, mikor és mennyit, a szövegekhez azonban jelszó nélkül nem fér hozzá. A jelszó elleni offline találgatás lehetséges (a PBKDF2 lassítja).

**Javítás:** a partnernevek álnevesítése egy, a jelszóból levezetett HMAC kulccsal minden tárolóban, a rekordok méretének kitöltése, a jelszótól független kulcsvédelem (pl. passkey vagy hardveres kulcs).

### 4. Nincs HTTPS

**Mi a helyzet:** a fejlesztői szerver sima HTTP-n és WS-en fut.

**Hatás:** a jelszó és a metaadat a hálózaton titkosítatlanul látszik, és a kliens kódját útközben is módosíthatnák.

**Javítás:** TLS (HTTPS és WSS), például egy fordított proxy mögött. Éles használathoz kötelező. A WebCrypto amúgy is csak biztonságos környezetben (`https` vagy `localhost`) érhető el.

### 5. Metaadat

**Mi a helyzet:** a szerver látja, ki kinek ír és mikor, valamint az üzenetek hozzávetőleges méretét.

**Javítás:** üzenetek kitöltése (padding) rögzített méretre; a kapcsolati minta elrejtése (pl. sealed sender, mix hálózat) jóval összetettebb.

### 6. Védekezés a találgatás és a túlterhelés ellen

**Mi a helyzet:** a belépési korlát csak kapcsolatonként érvényes, és egy felhasználó megtöltheti másét offline üzenetsorát.

**Javítás:** fiókonkénti és IP-cím alapú korlátozás, zárolás időablakkal, az üzenetsor korlátozása feladónként, a régi üzenetek lejárata.

### 7. Az újrajátszás elleni védelem részleges

**Mi a helyzet:** a sorszámok miatt az újrajátszás és a visszatükrözés észrevehető (lásd lent), de:
- a szerver az üzeneteket továbbra is **eldobhatja vagy késleltetheti**, ezt a kliens csak a sorszámugrásból látja, a hiányzó üzenet nem áll helyre,
- az **átrendezett** üzenet késve érkező tagját a kliens újrajátszásnak veszi és eldobja,
- a számlálók a helyi tárolóban vannak: ha valaki csak azokat törli (az identitáskulcsot nem), a fogadó oldalon az új üzenetek ismétlésként eldobásra kerülhetnek, amíg a sorszám a régi értéket el nem éri.

**Részben megoldva:** a kézbesítési visszaigazolás (✓/✓✓) jelzi a feladónak, hogy az üzenet megérkezett és visszafejtésre került. **Hátra van:** automatikus újraküldés a nem visszaigazolt üzenetekre, fogadó oldali ablak az átrendezett üzenetekhez, a számlálók tárolása a titkosított előzménnyel együtt.

## Funkcionális korlátok

| Hiányzik | Hatás | Lehetséges megoldás |
|---|---|---|
| **Több eszköz** | a kulcs egy böngészőhöz kötött, új böngészőből belépve új kulcs készül, amit a partnerek kulcsváltozásként látnak, a régi offline üzenetek elvesznek | eszközönkénti kulcsok, kulcs-szinkronizálás |
| **Kulcs-helyreállítás** | a böngészőadat törlése után a privát kulcs és az előzmény elvész | titkosított kulcs-biztonsági mentés |
| **Csoportos chat** | csak 1:1 beszélgetés van | csoportkulcs-kezelés (Sender Keys vagy MLS protokoll) |
| **Elveszett üzenetek kulcsváltozáskor** | a zárolt állapotban érkező üzenet nem fejthető vissza és nem kerül mentésre, elfogadás után sem áll helyre | a nyers üzenet megőrzése az elfogadásig |
| **Automatikus újraküldés** | a feladó a pipákból látja, hogy egy üzenet nem érkezett meg, de a program nem küldi újra magától | újraküldés a nem visszaigazolt üzenetekre |
| **Olvasási visszaigazolás** | nincs („látta”), mert adatvédelmi szempontból érzékenyebb, mint a kézbesítés | kapcsolható funkcióként |
| **Képek és fájlok** | csak szöveges üzenet küldhető | titkosított feltöltés és méretkorlát |
| **Jelszó- és fiókkezelés** | nincs jelszócsere, fiók törlése és kijelentkezési gomb | fiókkezelő felület |
| **Munkamenetek** | a kapcsolat egyben a munkamenet, nincs munkamenet-token | token alapú munkamenet |
| **Adatbázis** | a fiókok és az üzenetsor JSON fájlban vannak, nincs egyidejű elérés kezelése, nincs lejárat | adatbázis (pl. SQLite) |
| **Üzenetek törlése a másik oldalon** | az előzmény törlése csak a saját böngészőre vonatkozik | törlési kérés a partnernek |

## Megoldott korlátok

A dokumentáció írása közben két hiányosságot azonosítottunk, amelyeket utána a kódban is javítottunk.

### Üzenetek visszatükrözése és újrajátszása

**A hiba:** a két irány eredetileg ugyanazt a kulcsot használta, és az üzenet hitelesített adata csak a tartalom volt. Egy rosszindulatú szerver ezért
- a feladó saját üzenetét **visszaküldhette neki**, mintha a partnere írta volna (a visszafejtés sikerült volna),
- egy régi üzenetet **újrajátszhatott**.

**A javítás:**
- a közös titokból **irányonként külön kulcs** készül (HKDF), így a feladó saját kulcsával titkosított üzenet a fogadó irányú kulccsal nem fejthető vissza,
- az üzenet titkosított része **sorszámot** tartalmaz, a fogadó csak a növekvő sorszámot fogadja el, az ismétlést eldobja, a kiesést jelzi.

**Ellenőrzés:** a szerver `DEBUG_TAMPER=replay` és `DEBUG_TAMPER=reflect` kapcsolójával a rosszindulatú viselkedés szimulálható. Az újrajátszott üzenet a fogadónál egyszer jelenik meg és rendszerüzenet jelzi az ismétlést, a visszatükrözött üzenet a feladónál visszafejtési hibát ad. A javítás előtt a visszatükrözött üzenet a partner szavaként jelent volna meg.

### Nincs HKDF a kulcsleszármaztatásban

**A hiba:** a nyers ECDH titkot közvetlenül használtuk AES kulcsként.

**A javítás:** a titok egy **HKDF-SHA256** lépésen megy át, amelynek kontextusában a protokoll verziója, a két publikus kulcs és az irány szerepel.

Megjegyzés: a feladó és a címzett azonosítója a kulcsleszármaztatásba van kötve, nem az AES-GCM kiegészítő adatába (AAD). A hatás azonos, de az AAD használata a bevettebb megoldás lenne.

### A helyi előzmény titkosítatlan

**A hiba:** az IndexedDB-ben a visszafejtett üzenetek szövege volt.

**A javítás:** az előzmény minden rekordja AES-256-GCM-mel titkosítva kerül a lemezre, a kulcs a jelszóból készül (PBKDF2-HMAC-SHA256, 600 000 iteráció, fiókonként véletlen sóval), és csak a memóriában él. A meglévő titkosítatlan rekordokat a kliens az első belépéskor a helyükön titkosítja. Részletek: [Kriptográfiai megoldás](02-kriptografia.md).

**Ellenőrzés:** az F12 → Application → IndexedDB → `messages` tárolóban a rekordok csak `conv`, `v`, `iv` és `data` mezőt tartalmaznak, olvasható szöveg nincs.

## Javasolt továbbfejlesztési sorrend

1. HTTPS/WSS beállítása.
2. Védekezés a találgatás és a túlterhelés ellen.
3. Automatikus újraküldés a nem visszaigazolt üzenetekre (az újrajátszás-védelem teljessé tétele).
4. A partnernevek álnevesítése a helyi tárolóban.
5. Double Ratchet a forward secrecy-hez.
6. Csoportos chat.
