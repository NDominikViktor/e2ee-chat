// server/server.js
// Relay szerver: statikus fájlokat szolgál ki a client/ mappából, a WebSocket részen
// pedig regisztrációt, belépést és felhasználónév szerinti üzenet-útválasztást végez.
// A szerver nem látja az üzenetek tartalmát (az titkosított), csak a címzettet.
// A jelszavakat nem tároljuk, csak a sózott scrypt hash-üket.

import http from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocketServer, WebSocket } from 'ws';

const scryptAsync = promisify(scrypt);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.resolve(__dirname, '..', 'client');
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'users.json');
const PORT = process.env.PORT || 3000;
const DEBUG_RELAY = process.env.DEBUG_RELAY === '1'; // csak teszteléshez: kiírja, mit lát a szerver

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ico': 'image/x-icon',
};

const NAME_PATTERN = /^[\p{L}\p{N}_.-]{1,20}$/u; // betű, szám, _ . - és max. 20 karakter
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;
const MAX_FAILED_ATTEMPTS = 5; // ennyi sikertelen próbálkozás után bontjuk a kapcsolatot
const FAIL_DELAY_MS = 500; // minden sikertelen próbálkozás ennyit késik (lassítja a találgatást)
const RELAYED_TYPES = new Set(['hello', 'message']); // ezeket továbbítjuk a címzettnek

// --- Fiókok: kisbetűs név -> { name, salt, hash } ---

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
// Az írásokat sorba állítjuk, így nem futhatnak egymásra.
let saveQueue = Promise.resolve();
function saveAccounts() {
  saveQueue = saveQueue
    .then(async () => {
      const tmp = `${ACCOUNTS_FILE}.tmp`;
      await writeFile(tmp, JSON.stringify([...accounts.values()], null, 2));
      await rename(tmp, ACCOUNTS_FILE);
    })
    .catch((err) => console.error('A fiókok mentése nem sikerült:', err.message));
  return saveQueue;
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

// --- HTTP: a kliens fájlok kiszolgálása ---
const server = http.createServer(async (req, res) => {
  const urlPath = new URL(req.url, 'http://localhost').pathname;
  const requested = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.resolve(CLIENT_DIR, '.' + requested);

  // Védelem: ne lehessen a client/ mappán kívüli fájlt lekérni (pl. /../server.js)
  if (!filePath.startsWith(CLIENT_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const data = await readFile(filePath);
    const type = MIME_TYPES[path.extname(filePath)] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  } catch {
    res.writeHead(404);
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

// Az online felhasználók listájának kiküldése mindenkinek
function broadcastUserList() {
  const list = [...users.values()].map((u) => u.name);
  for (const { ws } of users.values()) {
    send(ws, { type: 'users', users: list });
  }
}

// Sikertelen regisztráció/belépés: késleltetés, számlálás, hibaüzenet
async function reject(ws, reason) {
  ws.failedAttempts += 1;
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
    let displayName = name;

    if (isRegister) {
      if (accounts.has(key)) return await reject(ws, 'taken');
      const { salt, hash } = await hashPassword(password);
      if (accounts.has(key)) return await reject(ws, 'taken'); // közben más foglalta le
      accounts.set(key, { name, salt, hash });
      await saveAccounts();
      console.log(`Új fiók: ${name}`);
    } else {
      const account = accounts.get(key);
      const ok = await verifyPassword(password, account ?? dummyAccount);
      if (!account || !ok) return await reject(ws, 'bad-credentials');
      displayName = account.name;
    }

    if (users.has(key)) return await reject(ws, 'already-online');
    if (ws.readyState !== WebSocket.OPEN) return; // közben bontotta a kapcsolatot

    users.set(key, { name: displayName, ws });
    ws.userKey = key;
    console.log(`Bejelentkezett: ${displayName} (${users.size} online)`);

    send(ws, { type: 'login-ok', name: displayName });
    broadcastUserList();
  } finally {
    ws.authBusy = false;
  }
}

wss.on('connection', (ws) => {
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

    // Innentől csak bejelentkezett felhasználó küldhet üzenetet
    if (!ws.userKey) return;
    if (!RELAYED_TYPES.has(msg.type) || typeof msg.to !== 'string') return;

    // A jelszó és más érzékeny mező ide nem kerülhet, az adat itt már csak
    // hello vagy titkosított message.
    if (DEBUG_RELAY) console.log('Szerver által látott adat:', data.toString());

    const target = users.get(msg.to.toLowerCase());
    if (!target) {
      send(ws, { type: 'delivery-error', to: msg.to });
      return;
    }

    // A "from" mezőt a szerver tölti ki, így a feladó nem tud más nevében üzenni.
    // Minden más mező (pl. iv, ciphertext, key) érintetlenül megy tovább.
    const { to, ...rest } = msg;
    send(target.ws, { ...rest, from: users.get(ws.userKey).name });
  });

  ws.on('close', () => {
    if (ws.userKey && users.get(ws.userKey)?.ws === ws) {
      users.delete(ws.userKey);
      console.log(`Kilépett: ${ws.userKey} (${users.size} online)`);
      broadcastUserList();
    }
  });

  ws.on('error', (err) => {
    console.error('WebSocket hiba:', err.message);
  });
});

// --- Indulás ---
await loadAccounts();
dummyAccount = await hashPassword('dummy-password');

server.listen(PORT, () => {
  console.log(`Szerver fut: http://localhost:${PORT} (${accounts.size} fiók betöltve)`);
});