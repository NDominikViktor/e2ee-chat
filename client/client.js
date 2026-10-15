// client/client.js
// WebSocket kapcsolat, kulcscsere és titkosított üzenetváltás.
// Az üzenetek (név + szöveg) titkosítva hagyják el a böngészőt, a szerver csak
// iv + ciphertext párokat lát.

import {
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  deriveSharedKey,
  encrypt,
  decrypt,
} from './crypto.js';

const messagesEl = document.getElementById('messages');
const form = document.getElementById('form');
const nameInput = document.getElementById('name');
const textInput = document.getElementById('text');
const sendButton = form.querySelector('button');
const statusEl = document.getElementById('status');

let socket = null;
let keyPair = null;   // saját ECDH kulcspár
let sharedKey = null; // a másik féllel közös AES kulcs (amíg nincs, nem küldhetünk)

// --- Állapot kijelzése ---

const STATES = {
  offline: ['Nincs kapcsolat', 'status-offline'],
  waiting: ['Várakozás a másik félre...', 'status-waiting'],
  secure: ['Titkosított kapcsolat', 'status-online'],
};

function setStatus(state) {
  const [label, cssClass] = STATES[state];
  statusEl.textContent = label;
  statusEl.className = `status ${cssClass}`;
  sendButton.disabled = state !== 'secure';
}

// Üzenet kirakása a listába. A tartalmat textContent-tel írjuk be (nem innerHTML),
// így a bejövő szöveg nem tud HTML-ként/scriptként értelmeződni (XSS ellen).
function addMessage(author, text, own = false) {
  const li = document.createElement('li');
  li.className = own ? 'message own' : 'message';

  const authorEl = document.createElement('span');
  authorEl.className = 'author';
  authorEl.textContent = author;

  const textEl = document.createElement('span');
  textEl.textContent = text;

  li.append(authorEl, textEl);
  messagesEl.append(li);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// --- Kulcscsere ---

// A saját publikus kulcs elküldése. A privát kulcs a böngészőből nem távozik.
async function sendHello() {
  const publicKey = await exportPublicKey(keyPair.publicKey);
  socket.send(JSON.stringify({ type: 'hello', key: publicKey }));
}

// A másik fél publikus kulcsából és a saját privát kulcsunkból közös kulcs készül.
async function handleHello(jwk) {
  const peerKey = await importPublicKey(jwk);
  sharedKey = await deriveSharedKey(keyPair.privateKey, peerKey);
  setStatus('secure');
}

// --- Titkosított üzenet fogadása ---

async function handleEncryptedMessage({ iv, ciphertext }) {
  if (!sharedKey) return;
  try {
    const plaintext = await decrypt(sharedKey, { iv, ciphertext });
    const { name, text } = JSON.parse(plaintext);
    addMessage(String(name), String(text));
  } catch {
    addMessage('Rendszer', 'Egy üzenetet nem sikerült visszafejteni.');
  }
}

// --- Kapcsolat ---

function connect() {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${protocol}://${location.host}`);

  socket.addEventListener('open', async () => {
    setStatus('waiting');
    await sendHello();
  });

  socket.addEventListener('message', async (event) => {
    try {
      const msg = JSON.parse(event.data);
      switch (msg.type) {
        case 'peer-joined': // valaki csatlakozott: küldjük el neki a kulcsunkat
          await sendHello();
          break;
        case 'hello': // megjött a másik fél kulcsa
          await handleHello(msg.key);
          break;
        case 'message': // titkosított üzenet
          await handleEncryptedMessage(msg);
          break;
        case 'peer-left': // a másik fél kilépett, a közös kulcs érvényét veszti
          sharedKey = null;
          setStatus('waiting');
          break;
      }
    } catch (err) {
      console.warn('Hibás üzenet érkezett:', err);
    }
  });

  socket.addEventListener('close', (event) => {
    sharedKey = null;
    setStatus('offline');
    if (event.code === 1013) {
      addMessage('Rendszer', 'A szoba tele van (legfeljebb 2 felhasználó).');
      return; // nincs újracsatlakozás
    }
    setTimeout(connect, 2000);
  });
}

// --- Küldés ---

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!sharedKey || socket?.readyState !== WebSocket.OPEN) return;

  const name = nameInput.value.trim();
  const text = textInput.value.trim();
  if (!name || !text) return;

  // A név és a szöveg együtt titkosítódik, a szerver a nevet sem látja
  const payload = await encrypt(sharedKey, JSON.stringify({ name, text }));
  socket.send(JSON.stringify({ type: 'message', ...payload }));

  addMessage(name, text, true); // a saját üzenetet közvetlenül mutatjuk
  textInput.value = '';
  textInput.focus();
});

// --- Indulás ---

async function init() {
  setStatus('offline');
  keyPair = await generateKeyPair(); // előbb kell kulcspár, csak utána kapcsolódunk
  connect();
}

init();