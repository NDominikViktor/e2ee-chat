// client/keystore.js
// Az IndexedDB nyers elérése. Tárolók:
//  - identities: a saját identitáskulcs, fiókonként (nem exportálható CryptoKey)
//  - peers: a partnerek először látott publikus kulcsa (trust on first use)
//  - counters: az üzenetek sorszámlálói
//  - vault: a helyi titkosításhoz szükséges só és ellenőrző blokk, fiókonként
//  - messages: az előzmény rekordjai; a tartalmuk titkosított, a titkosítást a vault.js végzi

const DB_NAME = 'e2ee-chat';
const DB_VERSION = 5;
const IDENTITIES = 'identities';
const PEERS = 'peers';
const MESSAGES = 'messages';
const COUNTERS = 'counters';
const VAULT = 'vault';

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDENTITIES)) db.createObjectStore(IDENTITIES);
      if (!db.objectStoreNames.contains(PEERS)) db.createObjectStore(PEERS);
      if (!db.objectStoreNames.contains(MESSAGES)) {
        const store = db.createObjectStore(MESSAGES, { keyPath: 'id', autoIncrement: true });
        store.createIndex('conv', 'conv'); // egy beszélgetés rekordjainak gyors lekérése
      }
      if (!db.objectStoreNames.contains(COUNTERS)) db.createObjectStore(COUNTERS);
      if (!db.objectStoreNames.contains(VAULT)) db.createObjectStore(VAULT);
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

// A kulcs neve: "saját név|partner neve" (a nevekben nem lehet "|" karakter).
export function pairId(me, peer) {
  return `${me.toLowerCase()}|${peer.toLowerCase()}`;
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

// Visszaadja a partnerhez mentett { x, y } publikus kulcsot, vagy undefined-ot.
export function loadPeerKey(me, peer) {
  return withStore(PEERS, 'readonly', (store) => store.get(pairId(me, peer)));
}

export function savePeerKey(me, peer, jwk) {
  return withStore(PEERS, 'readwrite', (store) =>
    store.put({ x: jwk.x, y: jwk.y }, pairId(me, peer))
  );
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

// --- A helyi titkosítás metaadatai ---
// Értéke: { salt, check }. A só a jelszóból levezetett kulcshoz kell, a check egy titkosított
// ismert érték, amellyel eldönthető, hogy a levezetett kulcs jó-e.

export function loadVaultMeta(name) {
  return withStore(VAULT, 'readonly', (store) => store.get(name.toLowerCase()));
}

export function saveVaultMeta(name, meta) {
  return withStore(VAULT, 'readwrite', (store) => store.put(meta, name.toLowerCase()));
}

// --- Előzmény-rekordok (nyers, a titkosítást a vault.js végzi) ---

export function addRecord(record) {
  return withStore(MESSAGES, 'readwrite', (store) => store.add(record));
}

// Egy beszélgetés összes rekordja, a mentés sorrendjében (az id automatikusan növekszik).
export function getRecords(me, peer) {
  return withStore(MESSAGES, 'readonly', (store) =>
    store.index('conv').getAll(IDBKeyRange.only(pairId(me, peer)))
  );
}

// A fiók összes rekordja (az átállásnál kell a régi, titkosítatlanok megkereséséhez).
export function getAccountRecords(me) {
  const prefix = `${me.toLowerCase()}|`;
  return withStore(MESSAGES, 'readonly', (store) =>
    store.index('conv').getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))
  );
}

// Rekordok felülírása az id-juk alapján, egyetlen tranzakcióban.
export function putRecords(records) {
  if (records.length === 0) return Promise.resolve();
  return withStore(MESSAGES, 'readwrite', (store) => {
    let last = null;
    for (const record of records) last = store.put(record);
    return last;
  });
}

// A beszélgetés összes rekordjának törlése.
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