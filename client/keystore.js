// client/keystore.js
// Tartós tárolás az IndexedDB-ben:
//  - identities: a saját identitáskulcs, fiókonként (a nem exportálható CryptoKey
//    objektumot a böngésző közvetlenül el tudja tárolni)
//  - peers: a partnerek először látott publikus kulcsa (trust on first use)

const DB_NAME = 'e2ee-chat';
const DB_VERSION = 2;
const IDENTITIES = 'identities';
const PEERS = 'peers';

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDENTITIES)) db.createObjectStore(IDENTITIES);
      if (!db.objectStoreNames.contains(PEERS)) db.createObjectStore(PEERS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(storeName, mode, action) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = action(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// --- Saját identitás ---

// Visszaadja a fiókhoz mentett { keyPair, publicJwk } objektumot, vagy undefined-ot.
export function loadIdentity(name) {
  return withStore(IDENTITIES, 'readonly', (store) => store.get(name.toLowerCase()));
}

export function saveIdentity(name, identity) {
  return withStore(IDENTITIES, 'readwrite', (store) => store.put(identity, name.toLowerCase()));
}

// --- Partnerek kulcsai ---
// A kulcs neve: "saját név|partner neve" (a nevekben nem lehet "|" karakter).

function peerId(me, peer) {
  return `${me.toLowerCase()}|${peer.toLowerCase()}`;
}

// Visszaadja a partnerhez mentett { x, y } publikus kulcsot, vagy undefined-ot.
export function loadPeerKey(me, peer) {
  return withStore(PEERS, 'readonly', (store) => store.get(peerId(me, peer)));
}

export function savePeerKey(me, peer, jwk) {
  return withStore(PEERS, 'readwrite', (store) =>
    store.put({ x: jwk.x, y: jwk.y }, peerId(me, peer))
  );
}