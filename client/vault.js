// client/vault.js
// A helyi előzmény titkosítása. A titkosító kulcs a jelszóból készül (PBKDF2), csak a
// memóriában él, és kijelentkezéskor eldobódik. A lemezre csak titkosított rekord kerül.
// Ha a kulcs nem áll rendelkezésre, az előzmény nem mentődik és nem töltődik be:
// a program sosem ír vissza titkosítatlan adatot.

import {
  pairId,
  loadVaultMeta,
  saveVaultMeta,
  addRecord,
  getRecords,
  getAccountRecords,
  putRecords,
  clearMessages as clearRecords,
} from './keystore.js';

const PBKDF2_ITERATIONS = 600_000;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const CHECK_VALUE = 'e2ee-chat/vault/v1';

let vaultKey = null;     // AES-GCM kulcs, nem exportálható, csak a memóriában él
let vaultAccount = null; // kinek a kulcsa

const enc = (text) => new TextEncoder().encode(text);

async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey('raw', enc(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

// A kiegészítő adat (aad) a rekord azonosítója: egy rekordot így nem lehet észrevétlenül
// másik beszélgetéshez vagy fiókhoz átmásolni.
async function seal(key, value, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc(aad) },
    key,
    enc(JSON.stringify(value))
  );
  return { iv, data: new Uint8Array(encrypted) };
}

async function open(key, { iv, data }, aad) {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: enc(aad) },
    key,
    data
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

// Az írásokat sorba állítjuk, így a rekordok sorrendje megegyezik az üzenetek sorrendjével.
let writeChain = Promise.resolve();
function serial(task) {
  const run = writeChain.then(task);
  writeChain = run.catch(() => {});
  return run;
}

// A régi, titkosítatlan rekordok titkosítása a helyükön (az id és a sorrend megmarad).
async function migrateLegacy(account) {
  const legacy = (await getAccountRecords(account)).filter((r) => r.v !== 2);
  if (legacy.length === 0) return;

  const converted = [];
  for (const { id, conv, kind, text, ts, seq, status } of legacy) {
    const sealed = await seal(vaultKey, { kind, text, ts, seq, status }, conv);
    converted.push({ id, conv, v: 2, ...sealed });
  }
  await putRecords(converted);
}

// Belépéskor hívjuk, a jelszóból levezeti a kulcsot. Visszaadja, hogy a korábbi előzmény
// nem volt-e olvasható (korábbi jelszóval készült), mert akkor új előzmény indul.
export async function unlockVault(name, password) {
  const account = name.toLowerCase();
  vaultKey = null;
  vaultAccount = null;
  let reset = false;

  const meta = await loadVaultMeta(account);
  if (meta?.salt && meta?.check) {
    const key = await deriveKey(password, meta.salt);
    try {
      if ((await open(key, meta.check, `vault|${account}`)) === CHECK_VALUE) vaultKey = key;
    } catch {
      // a vault egy másik jelszóval készült
    }
    reset = vaultKey === null;
  }

  if (!vaultKey) {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
    const key = await deriveKey(password, salt);
    await saveVaultMeta(account, { salt, check: await seal(key, CHECK_VALUE, `vault|${account}`) });
    vaultKey = key;
  }
  vaultAccount = account;

  await migrateLegacy(account);
  return { reset };
}

// Kijelentkezéskor, vagy ha a kapcsolat megszakad: a kulcs eldobása.
export function lockVault() {
  vaultKey = null;
  vaultAccount = null;
}

// --- Az előzmény műveletei (ugyanazok a nevek és aláírások, mint korábban a keystore.js-ben) ---

export function addMessage(me, peer, { kind, text, ts, seq, status }) {
  return serial(async () => {
    if (!vaultKey || vaultAccount !== me.toLowerCase()) return; // kulcs nélkül nem mentünk
    const conv = pairId(me, peer);
    const sealed = await seal(vaultKey, { kind, text, ts, seq, status }, conv);
    await addRecord({ conv, v: 2, ...sealed });
  });
}

export async function loadMessages(me, peer) {
  if (!vaultKey || vaultAccount !== me.toLowerCase()) return [];
  const conv = pairId(me, peer);
  const entries = [];
  for (const record of await getRecords(me, peer)) {
    if (record.v !== 2) continue;
    try {
      entries.push(await open(vaultKey, record, conv));
    } catch {
      // egy sérült vagy másik kulccsal készült rekordot kihagyunk
    }
  }
  return entries;
}

// Egy saját üzenet kézbesítési állapotának frissítése a sorszáma alapján.
// A sorszámok kulcscserénél nulláról újraindulnak, ezért a legutóbbi egyező üzenetet frissítjük.
export function setMessageStatus(me, peer, seq, status) {
  return serial(async () => {
    if (!vaultKey || vaultAccount !== me.toLowerCase()) return;
    const conv = pairId(me, peer);
    const records = await getRecords(me, peer);
    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i];
      if (record.v !== 2) continue;
      let entry;
      try {
        entry = await open(vaultKey, record, conv);
      } catch {
        continue;
      }
      if (entry.kind === 'own' && entry.seq === seq) {
        const sealed = await seal(vaultKey, { ...entry, status }, conv);
        await putRecords([{ id: record.id, conv, v: 2, ...sealed }]);
        return;
      }
    }
  });
}

export function clearMessages(me, peer) {
  return serial(() => clearRecords(me, peer));
}