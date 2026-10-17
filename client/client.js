// client/client.js
// Bejelentkezés, névjegyzék, beszélgetésenkénti kulcscsere és titkosított üzenetváltás.
// Minden partnerhez külön közös kulcs tartozik. A szerver csak a címzettet látja,
// az üzenet tartalmát (iv + ciphertext) nem tudja értelmezni.

import {
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  deriveSharedKey,
  encrypt,
  decrypt,
  fingerprint,
} from './crypto.js';

const loginScreen = document.getElementById('login');
const loginForm = document.getElementById('login-form');
const loginName = document.getElementById('login-name');
const loginError = document.getElementById('login-error');
const appEl = document.getElementById('app');
const meEl = document.getElementById('me');
const statusEl = document.getElementById('status');
const contactsEl = document.getElementById('contacts');
const peerNameEl = document.getElementById('peer-name');
const chatStatusEl = document.getElementById('chat-status');
const fingerprintEl = document.getElementById('fingerprint');
const messagesEl = document.getElementById('messages');
const form = document.getElementById('form');
const textInput = document.getElementById('text');
const sendButton = form.querySelector('button');

const LOGIN_ERRORS = {
  invalid: 'Érvénytelen név (1-20 karakter: betű, szám, _ . -).',
  taken: 'Ez a név már foglalt.',
};

// --- Állapot ---

let socket = null;
let myName = null;
let keyPair = null;       // saját ECDH kulcspár (egy munkamenetre, minden partnerhez ugyanaz)
let myPublicJwk = null;   // a saját publikus kulcs küldhető formában
let onlineUsers = [];     // a többi online felhasználó neve
let activeKey = null;     // a kiválasztott partner kisbetűs neve

// Beszélgetések: kisbetűs név -> {name, sharedKey, fingerprint, helloSent, messages, unread}
const conversations = new Map();

function getConversation(name) {
  const key = name.toLowerCase();
  if (!conversations.has(key)) {
    conversations.set(key, {
      name,
      sharedKey: null,
      fingerprint: null,
      helloSent: false,
      messages: [], // {kind: 'own' | 'peer' | 'system', text}
      unread: 0,
    });
  }
  return conversations.get(key);
}

function activeConversation() {
  return activeKey ? conversations.get(activeKey) : null;
}

function sendJson(obj) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(obj));
}

// --- Megjelenítés ---

function setConnection(online) {
  statusEl.textContent = online ? 'Kapcsolódva' : 'Nincs kapcsolat';
  statusEl.className = `status ${online ? 'status-online' : 'status-offline'}`;
}

function showLogin() {
  appEl.hidden = true;
  loginScreen.hidden = false;
}

function showApp() {
  loginScreen.hidden = true;
  appEl.hidden = false;
  meEl.textContent = myName;
}

// Üzenet kirakása. A tartalmat textContent-tel írjuk be (nem innerHTML),
// így a bejövő szöveg nem tud HTML-ként/scriptként értelmeződni (XSS ellen).
function appendMessage(conv, { kind, text }) {
  const li = document.createElement('li');
  li.className = kind === 'own' ? 'message own' : kind === 'system' ? 'message system' : 'message';

  if (kind === 'peer') {
    const authorEl = document.createElement('span');
    authorEl.className = 'author';
    authorEl.textContent = conv.name;
    li.append(authorEl);
  }

  const textEl = document.createElement('span');
  textEl.textContent = text;
  li.append(textEl);

  messagesEl.append(li);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderContacts() {
  contactsEl.replaceChildren();

  if (onlineUsers.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'contacts-empty';
    empty.textContent = 'Nincs más online felhasználó.';
    contactsEl.append(empty);
    return;
  }

  for (const name of onlineUsers) {
    const key = name.toLowerCase();
    const conv = conversations.get(key);

    const li = document.createElement('li');
    li.className = key === activeKey ? 'contact active' : 'contact';

    const label = document.createElement('span');
    label.textContent = (conv?.sharedKey ? '🔒 ' : '') + name;
    li.append(label);

    if (conv?.unread > 0) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = conv.unread;
      li.append(badge);
    }

    li.addEventListener('click', () => selectPeer(name));
    contactsEl.append(li);
  }
}

function renderChat() {
  const conv = activeConversation();
  messagesEl.replaceChildren();

  if (!conv) {
    peerNameEl.textContent = 'Válassz egy beszélgetőpartnert';
    chatStatusEl.textContent = '';
    chatStatusEl.className = 'status';
    fingerprintEl.hidden = true;
    textInput.disabled = true;
    sendButton.disabled = true;
    return;
  }

  peerNameEl.textContent = conv.name;
  const secure = conv.sharedKey !== null;
  chatStatusEl.textContent = secure ? 'Titkosított' : 'Kulcscsere...';
  chatStatusEl.className = `status ${secure ? 'status-online' : 'status-waiting'}`;

  if (conv.fingerprint) {
    const code = document.createElement('code');
    code.textContent = conv.fingerprint;
    fingerprintEl.replaceChildren(
      'Ujjlenyomat: ',
      code,
      ' – hasonlítsd össze a partnereddel más csatornán (telefon, élőben).'
    );
    fingerprintEl.hidden = false;
  } else {
    fingerprintEl.hidden = true;
  }

  textInput.disabled = !secure;
  sendButton.disabled = !secure;

  for (const m of conv.messages) appendMessage(conv, m);
}

// --- Kulcscsere ---

// A saját publikus kulcs elküldése egy konkrét partnernek.
// A privát kulcs a böngészőből nem távozik.
function sendHello(conv) {
  sendJson({ type: 'hello', to: conv.name, key: myPublicJwk });
  conv.helloSent = true;
}

async function handleHello(from, jwk) {
  const conv = getConversation(from);
  const peerKey = await importPublicKey(jwk);
  conv.sharedKey = await deriveSharedKey(keyPair.privateKey, peerKey);
  conv.fingerprint = await fingerprint(myPublicJwk, jwk);

  // Ha mi még nem küldtünk kulcsot, most válaszolunk (egyszer, így nincs oda-vissza ismétlés)
  if (!conv.helloSent) sendHello(conv);

  renderContacts();
  if (activeKey === from.toLowerCase()) renderChat();
}

// --- Beszélgetés kiválasztása ---

function selectPeer(name) {
  const conv = getConversation(name);
  activeKey = name.toLowerCase();
  conv.unread = 0;
  if (!conv.helloSent) sendHello(conv); // az első megnyitáskor indul a kulcscsere
  renderContacts();
  renderChat();
  textInput.focus();
}

// --- Üzenet fogadása ---

async function handleEncryptedMessage({ from, iv, ciphertext }) {
  const conv = conversations.get(String(from).toLowerCase());
  if (!conv?.sharedKey) return;

  let entry;
  try {
    const plaintext = await decrypt(conv.sharedKey, { iv, ciphertext });
    const { text } = JSON.parse(plaintext);
    entry = { kind: 'peer', text: String(text) };
  } catch {
    entry = { kind: 'system', text: 'Egy üzenetet nem sikerült visszafejteni.' };
  }

  conv.messages.push(entry);
  if (activeKey === from.toLowerCase()) {
    appendMessage(conv, entry);
  } else {
    conv.unread += 1;
    renderContacts();
  }
}

// --- Online lista szinkronizálása ---

function syncConversations() {
  const online = new Set(onlineUsers.map((n) => n.toLowerCase()));

  // Aki kilépett, annak a beszélgetése és a kulcsa megszűnik
  for (const key of [...conversations.keys()]) {
    if (!online.has(key)) {
      conversations.delete(key);
      if (key === activeKey) activeKey = null;
    }
  }

  renderContacts();
  renderChat();
}

// --- Kapcsolat ---

function resetSession() {
  myName = null;
  onlineUsers = [];
  activeKey = null;
  conversations.clear();
  showLogin();
}

async function handleServerMessage(event) {
  const msg = JSON.parse(event.data);

  switch (msg.type) {
    case 'login-ok':
      myName = msg.name;
      loginError.textContent = '';
      showApp();
      renderContacts();
      renderChat();
      break;
    case 'login-error':
      loginError.textContent = LOGIN_ERRORS[msg.reason] ?? 'Sikertelen belépés.';
      break;
    case 'users':
      if (myName === null) break;
      onlineUsers = msg.users.filter((n) => n.toLowerCase() !== myName.toLowerCase());
      syncConversations();
      break;
    case 'hello':
      await handleHello(String(msg.from), msg.key);
      break;
    case 'message':
      await handleEncryptedMessage(msg);
      break;
    case 'delivery-error': {
      const conv = conversations.get(String(msg.to).toLowerCase());
      if (conv) {
        const entry = { kind: 'system', text: 'Az üzenet nem kézbesíthető, a partner nincs online.' };
        conv.messages.push(entry);
        if (activeKey === conv.name.toLowerCase()) appendMessage(conv, entry);
      }
      break;
    }
  }
}

function connect() {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${protocol}://${location.host}`);

  // Az üzeneteket sorban dolgozzuk fel, így egy gyors egymásutáni hello és üzenet
  // nem előzheti meg egymást a kulcs levezetése közben.
  let queue = Promise.resolve();

  socket.addEventListener('open', () => setConnection(true));

  socket.addEventListener('message', (event) => {
    queue = queue
      .then(() => handleServerMessage(event))
      .catch((err) => console.warn('Hibás üzenet érkezett:', err));
  });

  socket.addEventListener('close', () => {
    const wasLoggedIn = myName !== null;
    resetSession();
    setConnection(false);
    if (wasLoggedIn) loginError.textContent = 'A kapcsolat megszakadt, jelentkezz be újra.';
    setTimeout(connect, 2000); // újracsatlakozás 2 mp múlva
  });
}

// --- Űrlapok ---

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (socket?.readyState !== WebSocket.OPEN) {
    loginError.textContent = 'Nincs kapcsolat a szerverrel.';
    return;
  }
  sendJson({ type: 'login', name: loginName.value.trim() });
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const conv = activeConversation();
  if (!conv?.sharedKey) return;

  const text = textInput.value.trim();
  if (!text) return;

  const payload = await encrypt(conv.sharedKey, JSON.stringify({ text }));
  sendJson({ type: 'message', to: conv.name, ...payload });

  const entry = { kind: 'own', text };
  conv.messages.push(entry);
  appendMessage(conv, entry); // a saját üzenetet közvetlenül mutatjuk
  textInput.value = '';
  textInput.focus();
});

// --- Indulás ---

async function init() {
  keyPair = await generateKeyPair(); // előbb kell kulcspár, csak utána kapcsolódunk
  myPublicJwk = await exportPublicKey(keyPair.publicKey);
  connect();
}

init();