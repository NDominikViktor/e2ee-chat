// client/crypto.js
// A kliensoldali titkosítás összes művelete egy helyen.
// Séma: ECDH (P-256) kulcscsere -> közös AES-256-GCM kulcs -> üzenetek titkosítása.
// A privát kulcs nem exportálható, a böngészőből nem tud kikerülni.

const ECDH_PARAMS = {name: 'ECDH', namedCurve: 'P-256'};
const AES_PARAMS = {name: 'AES-GCM', length: 256};
const IV_LENGTH = 12; // bájt, ez az AES-GCM ajánlott IV-hossza
const KDF_CONTEXT = 'e2ee-chat/v2'; // a kulcsleszármaztatás címkéje, egyben a protokoll verziója

// --- Base64 segédfüggvények (a bájtokat így tudjuk JSON-ban küldeni) ---

function toBase64(bytes){
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary);
}

function fromBase64(str){
    const binary = atob(str);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

// --- Kulcspár és kulcscsere ---

//Új ECDH kulcspárt generál. A privát kulcs nem exportálható (extractable: false),
// a publikus kulcs viszont mindig exportálható.
export async function generateKeyPair() {
    return crypto.subtle.generateKey(ECDH_PARAMS, false, ['deriveBits']);
}

// Publikus kulcs exportálása JWK formában (sima JSON objektum, küldhető a hálózaton).
export async function exportPublicKey(publicKey) {
    return crypto.subtle.exportKey('jwk', publicKey);
}

// A másik fél JWK-ként kapott publikus kulcsának importálása.
export async function importPublicKey(jwk){
    return crypto.subtle.importKey('jwk', jwk, ECDH_PARAMS, true, []);
}

// A saját privát és a másik fél publikus kulcsából két AES kulcsot vezet le, irányonként
// egyet. Az ECDH közös titkot nem használjuk közvetlenül kulcsként, hanem HKDF-SHA256-on
// vezetjük át, a kontextusba a két publikus kulcs és az irány is bekerül.
// Így a feladó és a címzett kulcsa különbözik: egy visszatükrözött üzenet visszafejtése hibával jár.
export async function deriveSessionKeys(privateKey, peerPublicKey, myJwk, peerJwk) {
  const secret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPublicKey },
    privateKey,
    256
  );
  const hkdfKey = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);

  const mine = `${myJwk.x}.${myJwk.y}`;
  const theirs = `${peerJwk.x}.${peerJwk.y}`;

  const derive = (from, to, usage) =>
    crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(32), // rögzített nulla só (az RFC 5869 szerint elhagyható), a kontextust az info adja
        info: new TextEncoder().encode(`${KDF_CONTEXT}|${from}>${to}`),
      },
      hkdfKey,
      AES_PARAMS,
      false,
      [usage]
    );

  // A küldő kulcsa megegyezik a fogadó oldalán levezetett fogadó kulccsal, és fordítva
  const [sendKey, receiveKey] = await Promise.all([
    derive(mine, theirs, 'encrypt'),
    derive(theirs, mine, 'decrypt'),
  ]);
  return { sendKey, receiveKey };
}

// --- Titkosítás és visszafejtés ---

// Szöveg titkosítása. Minden üzenethez új, véletlen IV kell:
// ugyanazzal a kulccsal ugyanazt az IV-t kétszer használni törné a biztonságot.
export async function encrypt(key, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const data = new TextEncoder().encode(plaintext);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(encrypted)),
  };
}

// Visszafejtés. Az AES-GCM hitelesít is: ha az üzenetet bárki módosította,
// vagy rossz a kulcs, a függvény hibát dob, ezt a hívónak kell kezelnie.
export async function decrypt(key, {iv, ciphertext}){
    const decrypted = await crypto.subtle.decrypt(
        {name: 'AES-GCM', iv: fromBase64(iv)},
        key, fromBase64(ciphertext)
    );
    return new TextDecoder().decode(decrypted);
}

// --- Ujjlenyomat ---

// A két fél publikus kulcsából számolt rövid azonosító. Mindkét oldal ugyanazt kapja
// (a sorrend rendezéssel egységes), ha a szerver közben kicserélt egy kulcsot,
// a két oldal ujjlenyomata eltér, és ezt a felek összehasonlítással észreveszik.
export async function fingerprint(jwkA, jwkB) {
  const parts = [jwkA, jwkB].map((k) => `${k.x}.${k.y}`).sort();
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(parts.join('|'))
  );
  const hex = [...new Uint8Array(digest).slice(0, 10)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return hex.match(/.{4}/g).join(' '); // pl. "A1B2 C3D4 E5F6 7890 ABCD"
}