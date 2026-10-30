# Kulcskezelés és megbízhatóság

A végpontok közötti titkosítás ereje azon múlik, hogy **valóban a partner kulcsával** titkosítunk-e. Ez a fejezet azt írja le, hogyan jut el a kulcs a partnerhez, és mit tesz az alkalmazás, hogy egy kicserélt kulcs ne maradjon észrevétlen.

## A kulcs életútja

1. **Regisztráció és első belépés.** A fióknak ekkor még nincs kulcsa. Belépés után a kliens megnézi, van-e mentett identitáskulcs ehhez a fiókhoz ebben a böngészőben (IndexedDB, `identities`). Ha nincs, újat generál és elmenti.
2. **Feltöltés.** A kliens a publikus kulcsot (`publish-key`) feltölti a szerverre. A szerver ellenőrzi, és a fiókhoz menti.
3. **Címtár.** A szerver minden bejelentkezett felhasználónak kiküldi az összes regisztrált felhasználó nevét, online állapotát és publikus kulcsát.
4. **Beszélgetés megnyitása.** A kliens a címtárból kiveszi a partner kulcsát, összeveti a korábban elmentettel, és ha rendben van, levezeti a közös kulcsot.

A privát kulcs a folyamat egyetlen pontján sem hagyja el a böngészőt.

## Az identitáskulcs

- **Fiókonként és böngészőnként** egy kulcspár van. Ugyanabban a böngészőben két fiók két külön kulcsot kap.
- Az oldal frissítése után ugyanaz a kulcs marad, így az **ujjlenyomat is állandó**.
- Ha a felhasználó másik böngészőből lép be, ott új kulcs készül, és a szerveren a fiókhoz tartozó publikus kulcs **felülíródik**. A partnerek ezt kulcsváltozásként látják majd (lásd lent). A kulcsok szinkronizálása több eszköz között nem megoldott.
- Ha a böngésző adatait törlik, a privát kulcs elvész, a régi üzenetek és az előzmény pedig nem állíthatók vissza.

## A szerver oldali kulcsellenőrzés

A feltöltött publikus kulcsot a szerver nem fogadja el vakon:

- csak a szükséges mezőket tartja meg (`kty`, `crv`, `x`, `y`),
- ellenőrzi, hogy a típus `EC`, a görbe `P-256`, a koordináták pedig pontosan 43 karakteres base64url értékek (32 bájt),
- a Node beépített `createPublicKey` függvényével ellenőrzi, hogy a pont valóban a görbén van-e, így érvénytelen kulcsot nem lehet a címtárba juttatni.

## Trust on first use (TOFU)

A szerver szolgáltatja a kulcsokat, ezért **egy rosszindulatú szerver hamis kulcsot is adhatna** egy partnerről (ez a közbeékelődéses, azaz MITM támadás). Az alkalmazás ez ellen a Signal és az SSH által is használt **első használatkori bizalom** elvét alkalmazza.

A kliens az IndexedDB `peers` tárolójába menti, hogy melyik partnerhez milyen kulcsot látott először. A kulcs neve `saját név|partner neve`, az érték a partner publikus kulcsának `x` és `y` koordinátája.

| Állapot | Mikor | Mi történik |
|---|---|---|
| **új** (`new`) | először látjuk a partner kulcsát | a kulcsot elmentjük, a beszélgetés használható; az ujjlenyomatot érdemes ellenőrizni |
| **ismert** (`known`) | a kulcs megegyezik a mentettel | minden megy a megszokott módon |
| **megváltozott** (`changed`) | más kulcs jön, mint amit mentettünk | a beszélgetés **zárolva**, a felhasználó dönt |

### Kulcsváltozás esetén

Ha a partner kulcsa megváltozik, a kliens:

- **nem vezet le közös kulcsot**, így sem küldeni, sem visszafejteni nem lehet,
- piros figyelmeztetést jelenít meg az új kulcs ujjlenyomatával,
- a névjegyzékben ⚠️ jelzi a partnert,
- csak az **„Elfogadom az új kulcsot”** gombra frissíti az elmentett kulcsot és nyitja meg újra a beszélgetést.

A változás magától, élőben is észrevehető: a címtár minden frissítésénél a kliens újraellenőrzi a megnyitott beszélgetések partnerkulcsait.

A kulcs változásának ártalmatlan oka lehet (új böngésző, törölt böngészőadat), de jelezhet támadást is. Erről a program nem tud dönteni, ezért a döntést a felhasználóra bízza. Az új kulcs elfogadása után a beszélgetés üzenetszámlálói nulláról indulnak, mert azok a kulcspárhoz kötöttek.

## Az ujjlenyomat ellenőrzése

Az ujjlenyomat minden beszélgetés tetején látható. A használata:

1. Mindkét fél megnyitja a beszélgetést a másikkal.
2. Az ujjlenyomatot **más csatornán** hasonlítják össze (telefon, élő beszélgetés), nem ugyanezen a szerveren át.
3. Ha az ujjlenyomatok egyeznek, a kulcsok hitelesek, vagyis a szerver nem cserélt ki egyet sem.

Ha a szerver kicserélné valamelyik kulcsot, a két fél két különböző ujjlenyomatot látna.

## Kulcsok és offline üzenetek

Az offline üzenet a **küldéskori** partnerkulccsal titkosított. Ha a címzett közben új identitáskulcsot kapott (például új böngészőből lépett be), a várakozó régi üzeneteket már nem tudja visszafejteni, mert azok a régi kulcshoz készültek. Ez a végpontok közötti titkosítás velejárója, a szerver sem tud segíteni, mert nem látja a tartalmat.

Hasonlóan: ha egy üzenet olyankor érkezik, amikor a beszélgetés `changed` állapotban van, a kliens nem tudja visszafejteni, és csak jelzi, hogy üzenet érkezett. Az üzenet maga nem kerül elmentésre.
