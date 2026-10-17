// server/server.js
// Relay szerver: statikus fájlokat szolgál ki a client/ mappából, a WebSocket részen
// pedig felhasználónév szerint irányítja az üzeneteket két felhasználó között.
// A szerver nem látja az üzenetek tartalmát (az titkosított), csak a címzettet.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.resolve(__dirname, '..', 'client');
const PORT = process.env.PORT || 3000;
const DEBUG_RELAY = process.env.DEBUG_RELAY === '1'; // csak teszteléshez: kiírja, mit lát a szerver

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ico': 'image/x-icon',
};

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
// A kisbetűs kulcs miatt "Anna" és "anna" ugyanannak számít.
const users = new Map();

const NAME_PATTERN = /^[\p{L}\p{N}_.-]{1,20}$/u; // betű, szám, _ . - és max. 20 karakter
const RELAYED_TYPES = new Set(['hello', 'message']); // ezeket továbbítjuk a címzettnek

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

function handleLogin(ws, rawName) {
  if (ws.userKey) return; // már be van jelentkezve

  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!NAME_PATTERN.test(name)) {
    send(ws, { type: 'login-error', reason: 'invalid' });
    return;
  }

  const key = name.toLowerCase();
  if (users.has(key)) {
    send(ws, { type: 'login-error', reason: 'taken' });
    return;
  }

  users.set(key, { name, ws });
  ws.userKey = key;
  console.log(`Bejelentkezett: ${name} (${users.size} online)`);

  send(ws, { type: 'login-ok', name });
  broadcastUserList();
}

wss.on('connection', (ws) => {
  ws.userKey = null; // amíg nem jelentkezik be, nem tud üzenetet küldeni

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return; // értelmezhetetlen adat, eldobjuk
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'login') {
      handleLogin(ws, msg.name);
      return;
    }

    // Innentől csak bejelentkezett felhasználó küldhet üzenetet
    if (!ws.userKey) return;
    if (!RELAYED_TYPES.has(msg.type) || typeof msg.to !== 'string') return;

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

server.listen(PORT, () => {
  console.log(`Szerver fut: http://localhost:${PORT}`);
});