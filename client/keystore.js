// client/keystore.js
// Az identitáskulcs tartós tárolása az IndexedDB-ben, fiókonként külön.
// A böngésző a nem exportálható CryptoKey objektumot közvetlenül el tudja tárolni,
// így a privát kulcs bájtjai sosem kerülnek ki a JavaScript kódhoz, és mégis megmarad
// az oldal frissítése után is.

const DB_NAME = 'e2ee-chat';
const STORE = 'identities';

function openDb(){
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function withStore(mode, action){
    const db = await openDb();
    try{
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            const request = action(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(request.result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    }
     finally{
            db.close();
    }
}

// Visszaadja a fiókhoz mentett { keyPair, publicJwk } objektumot, vagy undefined-ot.
export function loadIdentity(name){
    return withStore('readonly', (store) => store.get(name.toLowerCase()));
}

export function saveIdentity(name, identity){
    return withStore('readwrite', (store) => store.put(identity, name.toLowerCase()));
}