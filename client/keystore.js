// client/keystore.js
// Tartós tárolás az IndexedDB-ben:
//  - identities: a saját identitáskulcs, fiókonként (a nem exportálható CryptoKey
//    objektumot a böngésző közvetlenül el tudja tárolni)
//  - peers: a partnerek először látott publikus kulcsa (trust on first use)
//  - messages: a helyi üzenet-előzmény (visszafejtett szöveg, csak ebben a böngészőben)

const DB_NAME = 'e2ee-chat';
const DB_VERSION = 3;
const IDENTITIES = 'identities';
const PEERS = 'peers';
const MESSAGES = 'messages';
const COUNTERS = 'counters';

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDENTITIES)) db.createObjectStore(IDENTITIES);
      if (!db.objectStoreNames.contains(PEERS)) db.createObjectStore(PEERS);
      if (!db.objectStoreNames.contains(MESSAGES)) {
        const store = db.createObjectStore(MESSAGES, { keyPath: 'id', autoIncrement: true });
        store.createIndex('conv', 'conv'); // egy beszélgetés üzeneteinek gyors lekérése
      }
      if (!db.objectStoreNames.contains(COUNTERS)) db.createObjectStore(COUNTERS);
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

function pairId(me, peer) {
  return `${me.toLowerCase()}|${peer.toLowerCase()}`;
}

// Visszaadja a partnerhez mentett { x, y } publikus kulcsot, vagy undefined-ot.
export function loadPeerKey(me, peer) {
  return withStore(PEERS, 'readonly', (store) => store.get(pairId(me, peer)));
}

export function savePeerKey(me, peer, jwk) {
  return withStore(PEERS, 'readwrite', (store) =>
    store.put({ x: jwk.x, y: jwk.y }, pairId(me, peer))
  );
}

// --- Üzenet-előzmény ---

// Egy üzenet mentése: { kind: 'own' | 'peer', text, ts, seq, status }
// A seq és a status csak a saját üzeneteknél van (sorszám és kézbesítési állapot).
export function addMessage(me, peer, { kind, text, ts, seq, status }) {
  return withStore(MESSAGES, 'readwrite', (store) =>
    store.add({ conv: pairId(me, peer), kind, text, ts, seq, status })
  );
}

// A beszélgetés összes üzenete, a mentés sorrendjében (az id automatikusan növekszik).
export function loadMessages(me, peer) {
  return withStore(MESSAGES, 'readonly', (store) =>
    store.index('conv').getAll(IDBKeyRange.only(pairId(me, peer)))
  );
}

// A beszélgetés összes üzenetének törlése.
export function clearMessages(me, peer) {
  return withStore(MESSAGES, 'readwrite', (store) => {
    const request = store.index('conv').openKeyCursor(IDBKeyRange.only(pairId(me, peer)));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      }
    };
    return request;
  });
}

// --- Üzenetszámlálók (újrajátszás elleni védelem) ---
// Értéke: { epoch, sent, received }. Az epoch a két publikus kulcsból áll,
// más kulcspárhoz új, nulláról induló számlálók tartoznak.

export function loadCounters(me, peer) {
  return withStore(COUNTERS, 'readonly', (store) => store.get(pairId(me, peer)));
}

export function saveCounters(me, peer, counters) {
  return withStore(COUNTERS, 'readwrite', (store) => store.put({ ...counters }, pairId(me, peer)));
}

// Egy saját üzenet kézbesítési állapotának frissítése a sorszáma alapján.
// A sorszámok kulcscserénél nulláról újraindulnak, ezért a legutóbbi egyező üzenetet frissítjük.
export function setMessageStatus(me, peer, seq, status) {
  return withStore(MESSAGES, 'readwrite', (store) => {
    const request = store.index('conv').openCursor(IDBKeyRange.only(pairId(me, peer)), 'prev');
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const value = cursor.value;
      if (value.kind === 'own' && value.seq === seq) {
        cursor.update({ ...value, status }); // megtaláltuk, itt megállunk
      } else {
        cursor.continue();
      }
    };
    return request;
  });
}