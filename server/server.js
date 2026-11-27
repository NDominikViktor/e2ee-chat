// server/server.js
// Relay szerver: statikus fájlokat szolgál ki a client/ mappából, a WebSocket részen
// regisztrációt, belépést, publikus kulcs-címtárat és üzenet-útválasztást végez.
// A szerver nem látja az üzenetek tartalmát (az titkosított), csak a címzettet.
// A jelszavakat nem tároljuk, csak a sózott scrypt hash-üket. A privát kulcsok
// sosem kerülnek a szerverre, csak a publikusak.

import http from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrypt, randomBytes, timingSafeEqual, createPublicKey } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocketServer, WebSocket } from 'ws';
import https from 'node:https';
import { readFileSync } from 'node:fs';

const scryptAsync = promisify(scrypt);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.resolve(__dirname, '..', 'client');
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'users.json');
const QUEUE_FILE = path.join(DATA_DIR, 'queue.json');
const PORT = process.env.PORT || 3000;
const DEBUG_RELAY = process.env.DEBUG_RELAY === '1'; // csak teszteléshez: kiírja, mit lát a szerver
// Opcionális TLS (HTTPS és WSS): ha a két fájl útvonala meg van adva, a szerver titkosított csatornán fut
const TLS_CERT = process.env.TLS_CERT;
const TLS_KEY = process.env.TLS_KEY;
const USE_TLS = Boolean(TLS_CERT && TLS_KEY);
const tlsOptions = USE_TLS ? { cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) } : {};
// Csak éles üzemben állítsd be: a böngésző a localhost minden portjára megjegyezné
const HSTS_MAX_AGE = Number(process.env.HSTS_MAX_AGE) || 0;
const DEBUG_TAMPER = process.env.DEBUG_TAMPER ?? ''; // csak teszt: 'replay' vagy 'reflect', rosszindulatú szerver szimulálása

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ico': 'image/x-icon',
};

const NAME_PATTERN = /^[\p{L}\p{N}_.-]{1,20}$/u; // betű, szám, _ . - és max. 20 karakter
const COORDINATE = /^[A-Za-z0-9_-]{43}$/; // P-256 koordináta base64url-ben (32 bájt)
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;
const MAX_FAILED_ATTEMPTS = 5; // ennyi sikertelen próbálkozás után bontjuk a kapcsolatot
const FAIL_DELAY_MS = 500; // minden sikertelen próbálkozás ennyit késik (lassítja a találgatást)
const MAX_FIELD_LENGTH = 32 * 1024; // az iv és a ciphertext mező felső korlátja
const MAX_QUEUED_PER_USER = 500; // egy címzettnek legfeljebb ennyi offline üzenet várakozhat
const MAX_QUEUED_PER_SENDER = 100; // egy feladó ennyi üzenetet tehet egy címzett üzenetsorába
const QUEUE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // a 30 napnál régebbi offline üzenetek lejárnak

// --- Fiókok: kisbetűs név -> { name, salt, hash, publicKey } ---

const accounts = new Map();
let dummyAccount = null; // ismeretlen név esetén ezzel számolunk, hogy az idő ne áruljon el semmit

async function loadAccounts() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const list = JSON.parse(await readFile(ACCOUNTS_FILE, 'utf8'));
    for (const acc of list) accounts.set(acc.name.toLowerCase(), acc);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err; // hiányzó fájl rendben van (első indulás)
  }
}

// Mentés ideiglenes fájlon át, hogy egy megszakadt írás ne rontsa el a meglévő fájlt.
// Az írásokat fájlonként sorba állítjuk, így nem futhatnak egymásra.
function createSaver(file, getData) {
  let chain = Promise.resolve();
  return () => {
    chain = chain
      .then(async () => {
        const tmp = `${file}.tmp`;
        await writeFile(tmp, JSON.stringify(getData(), null, 2));
        await rename(tmp, file);
      })
      .catch((err) => console.error(`Mentés nem sikerült (${path.basename(file)}):`, err.message));
    return chain;
  };
}

const saveAccounts = createSaver(ACCOUNTS_FILE, () => [...accounts.values()]);

// --- Offline üzenetsor: kisbetűs címzett -> [{ from, iv, ciphertext, ts }] ---
// Csak titkosított üzenetek kerülnek ide, a szerver a tartalmukat nem látja.
const queue = new Map();
const saveQueue = createSaver(QUEUE_FILE, () => Object.fromEntries(queue));

async function loadQueue() {
  try {
    const data = JSON.parse(await readFile(QUEUE_FILE, 'utf8'));
    for (const [key, list] of Object.entries(data)) {
      if (Array.isArray(list) && list.length > 0) queue.set(key, list);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err; // hiányzó fájl rendben van (első indulás)
  }
}

// A felhasználónak címzett, várakozó üzenetek kézbesítése belépéskor.
async function deliverQueued(ws, key) {
  const pending = queue.get(key);
  if (!pending?.length || ws.readyState !== WebSocket.OPEN) return;

  for (const entry of pending) {
    send(ws, { type: 'message', ...entry });
  }
  queue.delete(key);
  await saveQueue();
}

function pruneQueue() {
  const cutoff = Date.now() - QUEUE_TTL_MS;
  let changed = false;
  for (const [key, list] of queue) {
    const fresh = list.filter((e) => typeof e.ts === 'number' && e.ts >= cutoff);
    if (fresh.length !== list.length) {
      changed = true;
      if (fresh.length > 0) queue.set(key, fresh);
      else queue.delete(key);
    }
  }
  if (changed) saveQueue();
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return { salt: salt.toString('base64'), hash: hash.toString('base64') };
}

async function verifyPassword(password, account) {
  const salt = Buffer.from(account.salt, 'base64');
  const expected = Buffer.from(account.hash, 'base64');
  const actual = await scryptAsync(password, salt, expected.length);
  return timingSafeEqual(actual, expected); // állandó idejű összehasonlítás
}

// A kliens által küldött publikus kulcs ellenőrzése. Csak a szükséges mezőket tartjuk meg,
// és ellenőrizzük, hogy a pont valóban a P-256 görbén van-e.
function sanitizePublicKey(jwk) {
  if (!jwk || typeof jwk !== 'object') return null;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return null;
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') return null;
  if (!COORDINATE.test(jwk.x) || !COORDINATE.test(jwk.y)) return null;

  const clean = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  try {
    createPublicKey({ key: clean, format: 'jwk' }); // hibát dob, ha nem érvényes pont
  } catch {
    return null;
  }
  return clean;
}

// --- HTTP: a kliens fájlok kiszolgálása ---

// Biztonsági fejlécek minden válaszhoz. A szigorú CSP csak a saját forrásból engedi a scriptet
// és a stílust, tiltja az inline scriptet és az eval-t, és a kapcsolatot is a saját szerverre korlátozza.
function securityHeaders(req) {
  const host = req.headers.host ?? '';
  // A WebSocket címét kifejezetten felvesszük (egyes böngészők a 'self'-et nem terjesztik ki ws:/wss: sémára)
  const wsOrigins = /^[\w.:[\]-]+$/.test(host) ? ` ws://${host} wss://${host}` : '';
  
  const headers = {
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      `connect-src 'self'${wsOrigins}`,
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  if (USE_TLS && HSTS_MAX_AGE > 0) headers['Strict-Transport-Security'] = `max-age=${HSTS_MAX_AGE}`;
  return headers;
}

const server = (USE_TLS ? https : http).createServer(tlsOptions, async (req, res) => {
  const headers = securityHeaders(req);
  const urlPath = new URL(req.url, 'http://localhost').pathname;
  const requested = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.resolve(CLIENT_DIR, '.' + requested);

  // Védelem: ne lehessen a client/ mappán kívüli fájlt lekérni (pl. /../server.js)
  if (!filePath.startsWith(CLIENT_DIR + path.sep)) {
    res.writeHead(403, headers);
    res.end('Forbidden');
    return;
  }

  try {
    const data = await readFile(filePath);
    const type = MIME_TYPES[path.extname(filePath)] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, ...headers });
    res.end(data);
  } catch {
    res.writeHead(404, headers);
    res.end('Not found');
  }
});

// --- WebSocket ---
// maxPayload: 64 KB-nál nagyobb üzenetet a szerver eldob (és bontja a kapcsolatot)
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

// Online felhasználók: kisbetűs név -> { name, ws }
const users = new Map();

function send(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

// A címtár: minden regisztrált felhasználó, online jelzéssel és publikus kulccsal.
// A kulcs null, ha a felhasználó még nem töltött fel egyet.
function buildDirectory() {
  return [...accounts.values()]
    .map((account) => ({
      name: account.name,
      online: users.has(account.name.toLowerCase()),
      key: account.publicKey ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// A címtár kiküldése minden bejelentkezett felhasználónak
function broadcastDirectory() {
  const directory = buildDirectory();
  for (const { ws } of users.values()) {
    send(ws, { type: 'users', users: directory });
  }
}

// --- Sebességkorlátozás (memóriában, a szerver újraindításáig él) ---
const WINDOW_MS = 15 * 60 * 1000;           // a sikertelen belépések számlálásának időablaka
const MAX_FAILS_PER_ACCOUNT = 10;           // fiókonként ennyi sikertelen próba után zárolás
const MAX_FAILS_PER_IP = 20;                // IP-címenként ennyi sikertelen próba után zárolás
const MAX_REGISTRATIONS_PER_IP = 5;         // IP-címenként ennyi regisztráció óránként
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // csak megbízható fordított proxy mögött!

const failsByAccount = new Map();     // kisbetűs név -> [időbélyegek]
const failsByIp = new Map();
const registrationsByIp = new Map();

// Az ablakon belüli időbélyegek listája (a régieket eldobja)
function recent(map, key, windowMs) {
  const now = Date.now();
  const list = (map.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length > 0) map.set(key, list);
  else map.delete(key);
  return list;
}

function record(map, key) {
  const list = map.get(key) ?? [];
  list.push(Date.now());
  map.set(key, list);
}

function clientIp(req) {
  const direct = req.socket.remoteAddress ?? 'unknown';
  if (!TRUST_PROXY) return direct;
  const forwarded = req.headers['x-forwarded-for'];
  return typeof forwarded === 'string' ? forwarded.split(',')[0].trim() || direct : direct;
}

// A lejárt bejegyzések rendszeres törlése, hogy a számlálók ne nőjenek a végtelenségig
setInterval(() => {
  for (const [map, windowMs] of [
    [failsByAccount, WINDOW_MS],
    [failsByIp, WINDOW_MS],
    [registrationsByIp, REGISTER_WINDOW_MS],
  ]) {
    for (const key of [...map.keys()]) recent(map, key, windowMs);
  }
}, 60_000).unref();

// Sikertelen regisztráció/belépés: késleltetés, számlálás, hibaüzenet
async function reject(ws, reason, accountKey = null) {
  ws.failedAttempts += 1;
  if (reason !== 'rate-limited') {
    record(failsByIp, ws.ip);
    if (accountKey && reason === 'bad-credentials') record(failsByAccount, accountKey);
  }
  await sleep(FAIL_DELAY_MS);
  send(ws, { type: 'login-error', reason });
  if (ws.failedAttempts >= MAX_FAILED_ATTEMPTS) {
    ws.close(1008, 'Too many attempts');
  }
}

// Regisztráció és belépés közös kezelése
async function handleAuth(ws, msg) {
  if (ws.userKey || ws.authBusy) return; // már be van lépve, vagy épp fut egy kérése
  ws.authBusy = true;

  try {
    const name = typeof msg.name === 'string' ? msg.name.trim() : '';
    const password = typeof msg.password === 'string' ? msg.password : '';
    const isRegister = msg.type === 'register';

    if (!NAME_PATTERN.test(name)) return await reject(ws, 'invalid');
    if (password.length > MAX_PASSWORD) return await reject(ws, 'bad-credentials');
    if (isRegister && password.length < MIN_PASSWORD) return await reject(ws, 'weak-password');

    const key = name.toLowerCase();
        // Sebességkorlát: ha túl sok sikertelen próba volt, a jelszót ellenőrizni sem kell (olcsó elutasítás)
    if (
      recent(failsByIp, ws.ip, WINDOW_MS).length >= MAX_FAILS_PER_IP ||
      recent(failsByAccount, key, WINDOW_MS).length >= MAX_FAILS_PER_ACCOUNT ||
      (isRegister && recent(registrationsByIp, ws.ip, REGISTER_WINDOW_MS).length >= MAX_REGISTRATIONS_PER_IP)
    ) {
      return await reject(ws, 'rate-limited');
    }
    let displayName = name;

    if (isRegister) {
      if (accounts.has(key)) return await reject(ws, 'taken');
      const { salt, hash } = await hashPassword(password);
      if (accounts.has(key)) return await reject(ws, 'taken'); // közben más foglalta le
      accounts.set(key, { name, salt, hash, publicKey: null });
      await saveAccounts();
      console.log(`Új fiók: ${name}`);
      record(registrationsByIp, ws.ip);
    } else {
      const account = accounts.get(key);
      const ok = await verifyPassword(password, account ?? dummyAccount);
      if (!account || !ok) return await reject(ws, 'bad-credentials', key);
      displayName = account.name;
      failsByAccount.delete(key); // a sikeres belépés törli a hibaszámlálót
    }

    if (users.has(key)) return await reject(ws, 'already-online');
    if (ws.readyState !== WebSocket.OPEN) return; // közben bontotta a kapcsolatot

    users.set(key, { name: displayName, ws });
    ws.userKey = key;
    console.log(`Bejelentkezett: ${displayName} (${users.size} online)`);

    send(ws, { type: 'login-ok', name: displayName });
    broadcastDirectory();
    await deliverQueued(ws, key);
  } finally {
    ws.authBusy = false;
  }
}

// A bejelentkezett felhasználó publikus kulcsának feltöltése (belépés után a kliens ezt küldi).
// Új böngészőből belépve a kulcs lecserélődik, ezt a partnerek kulcsváltozásként látják majd.
async function handlePublishKey(ws, rawKey) {
  const key = sanitizePublicKey(rawKey);
  if (!key) {
    send(ws, { type: 'key-error', reason: 'invalid' });
    return;
  }

  const account = accounts.get(ws.userKey);
  if (!account) return;
  account.publicKey = key;
  await saveAccounts();

  send(ws, { type: 'key-ok' });
  broadcastDirectory();
}

wss.on('connection', (ws, req) => {
  ws.ip = clientIp(req);
  ws.userKey = null; // amíg nem jelentkezik be, nem tud üzenetet küldeni
  ws.authBusy = false;
  ws.failedAttempts = 0;

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return; // értelmezhetetlen adat, eldobjuk
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'login' || msg.type === 'register') {
      handleAuth(ws, msg).catch((err) => console.error('Hitelesítési hiba:', err.message));
      return;
    }

    // Innentől csak bejelentkezett felhasználó küldhet bármit
    if (!ws.userKey) return;

    if (msg.type === 'publish-key') {
      handlePublishKey(ws, msg.key).catch((err) => console.error('Kulcsmentési hiba:', err.message));
      return;
    }

    if (msg.type !== 'message' || typeof msg.to !== 'string') return;
    if (typeof msg.iv !== 'string' || typeof msg.ciphertext !== 'string') return;
    if (msg.iv.length > MAX_FIELD_LENGTH || msg.ciphertext.length > MAX_FIELD_LENGTH) return;

    // Itt már csak titkosított üzenet lehet: a szerver a címzettet és az iv/ciphertext
    // mezőket látja, a tartalmat nem.
    if (DEBUG_RELAY) console.log('Szerver által látott adat:', data.toString());

    const targetKey = msg.to.toLowerCase();
    if (!accounts.has(targetKey)) {
      send(ws, { type: 'delivery-error', to: msg.to, reason: 'unknown' });
      return;
    }

        // A "from" és a "ts" mezőt a szerver tölti ki, így a feladó nem tud más nevében üzenni.
    // Csak a várt mezőket adjuk tovább.
    const entry = {
      from: users.get(ws.userKey).name,
      iv: msg.iv,
      ciphertext: msg.ciphertext,
      ts: Date.now(),
    };

    const target = users.get(targetKey);
    if (target) {
      send(target.ws, { type: 'message', ...entry });
      // Csak tesztelésre: egy rosszindulatú szerver viselkedésének szimulálása
      if (DEBUG_TAMPER === 'replay') send(target.ws, { type: 'message', ...entry });
      if (DEBUG_TAMPER === 'reflect') send(ws, { type: 'message', ...entry, from: target.name });
      return;
    }

    // A címzett offline: eltároljuk, és belépéskor kézbesítjük
    const pending = queue.get(targetKey) ?? [];
    if (pending.length >= MAX_QUEUED_PER_USER) {
      send(ws, { type: 'delivery-error', to: msg.to, reason: 'queue-full' });
      return;
    }
        // Egy feladó nem töltheti meg egyedül a címzett üzenetsorát
    if (pending.filter((e) => e.from === entry.from).length >= MAX_QUEUED_PER_SENDER) {
      send(ws, { type: 'delivery-error', to: msg.to, reason: 'sender-limit' });
      return;
    }
    pending.push(entry);
    queue.set(targetKey, pending);
    saveQueue();
  });

  ws.on('close', () => {
    if (ws.userKey && users.get(ws.userKey)?.ws === ws) {
      users.delete(ws.userKey);
      console.log(`Kilépett: ${ws.userKey} (${users.size} online)`);
      broadcastDirectory();
    }
  });

  ws.on('error', (err) => {
    console.error('WebSocket hiba:', err.message);
  });
});

// --- Indulás ---
await loadAccounts();
await loadQueue();
pruneQueue();
setInterval(pruneQueue, 60 * 60 * 1000).unref(); // óránként újra 
dummyAccount = await hashPassword('dummy-password');

server.listen(PORT, () => {
    console.log(`Szerver fut: ${USE_TLS ? 'https' : 'http'}://localhost:${PORT} (${accounts.size} fiók betöltve)`);
});