// client/client.js
// Regisztráció/belépés, tartós identitáskulcs, névjegyzék, beszélgetésenkénti
// kulcscsere és titkosított üzenetváltás. Minden partnerhez külön közös kulcs tartozik.
// A szerver csak a címzettet látja, az üzenet tartalmát (iv + ciphertext) nem.

import {
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  deriveSharedKey,
  encrypt,
  decrypt,
  fingerprint,
} from './crypto.js';
import { loadIdentity, saveIdentity, loadPeerKey, savePeerKey } from './keystore.js';

const loginScreen = document.getElementById('login');
const loginForm = document.getElementById('login-form');
const loginName = document.getElementById('login-name');
const loginPassword = document.getElementById('login-password');
const registerButton = document.getElementById('register-btn');
const loginError = document.getElementById('login-error');
const appEl = document.getElementById('app');
const meEl = document.getElementById('me');
const statusEl = document.getElementById('status');
const contactsEl = document.getElementById('contacts');
const peerNameEl = document.getElementById('peer-name');
const chatStatusEl = document.getElementById('chat-status');
const fingerprintEl = document.getElementById('fingerprint');
const keyWarningEl = document.getElementById('key-warning');
const keyWarningText = document.getElementById('key-warning-text');
const keyAcceptButton = document.getElementById('key-accept');
const messagesEl = document.getElementById('messages');
const form = document.getElementById('form');
const textInput = document.getElementById('text');
const sendButton = form.querySelector('button');

const LOGIN_ERRORS = {
  invalid: 'Érvénytelen név (1-20 karakter: betű, szám, _ . -).',
  taken: 'Ez a név már foglalt.',
  'weak-password': 'A jelszó legalább 8 karakter legyen.',
  'bad-credentials': 'Hibás név vagy jelszó.',
  'already-online': 'Ez a fiók már be van lépve.',
};

// --- Állapot ---

let socket = null;
let myName = null;
let keyPair = null;       // a fiók tartós ECDH kulcspárja (belépés után töltődik be)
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
      trust: null,   // 'new' (első találkozás), 'known' (egyezik), 'changed' (megváltozott)
      pending: null, // elfogadásra váró új kulcs: { jwk }
      messages: [],  // {kind: 'own' | 'peer' | 'system', text}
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

// --- Identitáskulcs ---

// Betölti a fiók mentett kulcspárját, ha nincs, újat készít és elmenti.
// Így a kulcs (és az ujjlenyomat) frissítés után is ugyanaz marad.
async function loadOrCreateIdentity(name) {
  try {
    const stored = await loadIdentity(name);
    if (stored?.keyPair && stored?.publicJwk) return stored;
  } catch (err) {
    console.warn('Az identitáskulcs betöltése nem sikerült:', err);
  }

  const newKeyPair = await generateKeyPair();
  const identity = {
    keyPair: newKeyPair,
    publicJwk: await exportPublicKey(newKeyPair.publicKey),
  };
  try {
    await saveIdentity(name, identity);
  } catch (err) {
    console.warn('Az identitáskulcs mentése nem sikerült, csak erre a munkamenetre él:', err);
  }
  return identity;
}

// --- Megjelenítés ---

function setConnection(online) {
  statusEl.textContent = online ? 'Kapcsolódva' : 'Nincs kapcsolat';
  statusEl.className = `status ${online ? 'status-online' : 'status-offline'}`;
}

function setAuthBusy(busy) {
  for (const button of loginForm.querySelectorAll('button')) button.disabled = busy;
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
    label.textContent = (conv?.trust === 'changed' ? '⚠️ ' : conv?.sharedKey ? '🔒 ' : '') + name;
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
    keyWarningEl.hidden = true;
    textInput.disabled = true;
    sendButton.disabled = true;
    return;
  }

  peerNameEl.textContent = conv.name;
  const secure = conv.sharedKey !== null;
  const changed = conv.trust === 'changed';

  if (changed) {
    chatStatusEl.textContent = 'Kulcs megváltozott!';
    chatStatusEl.className = 'status status-offline';
  } else {
    chatStatusEl.textContent = secure ? 'Titkosított' : 'Kulcscsere...';
    chatStatusEl.className = `status ${secure ? 'status-online' : 'status-waiting'}`;
  }

  if (conv.fingerprint) {
    const code = document.createElement('code');
    code.textContent = conv.fingerprint;
    fingerprintEl.replaceChildren(
      changed ? 'Az új kulcs ujjlenyomata: ' : 'Ujjlenyomat: ',
      code,
      ' – hasonlítsd össze a partnereddel más csatornán (telefon, élőben).'
    );
    fingerprintEl.hidden = false;
  } else {
    fingerprintEl.hidden = true;
  }

  keyWarningEl.hidden = !changed;
  if (changed) {
    keyWarningText.textContent =
      `${conv.name} kulcsa megváltozott, mióta utoljára beszéltetek. ` +
      'Lehet, hogy új böngészőből lépett be, de az is lehet, hogy valaki közbeavatkozik. ' +
      'Ellenőrizd az új ujjlenyomatot a partnereddel más csatornán, és csak utána fogadd el.';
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

// A partner kulcsából közös kulcsot és ujjlenyomatot készít, a beszélgetés biztonságossá válik.
async function establish(conv, jwk) {
  const peerKey = await importPublicKey(jwk);
  conv.sharedKey = await deriveSharedKey(keyPair.privateKey, peerKey);
  conv.fingerprint = await fingerprint(myPublicJwk, jwk);
  conv.pending = null;
}

async function handleHello(from, jwk) {
  const conv = getConversation(from);

  // Ismerjük-e már ezt a partnert? Ha igen, a kulcsa egyezik-e a korábbival?
  let stored = null;
  try {
    stored = (await loadPeerKey(myName, conv.name)) ?? null;
  } catch (err) {
    console.warn('A partner kulcsának betöltése nem sikerült:', err);
  }

  if (stored && (stored.x !== jwk.x || stored.y !== jwk.y)) {
    // A kulcs megváltozott: nem fogadjuk el automatikusan, amíg a felhasználó nem dönt.
    // Addig nincs közös kulcs, így küldeni és fogadni sem lehet.
    conv.sharedKey = null;
    conv.fingerprint = await fingerprint(myPublicJwk, jwk);
    conv.pending = { jwk };
    conv.trust = 'changed';
  } else {
    await establish(conv, jwk);
    conv.trust = stored ? 'known' : 'new';
    if (!stored) {
      try {
        await savePeerKey(myName, conv.name, jwk); // első találkozás: megjegyezzük
      } catch (err) {
        console.warn('A partner kulcsának mentése nem sikerült:', err);
      }
    }
  }

  // Ha mi még nem küldtünk kulcsot, most válaszolunk (egyszer, így nincs oda-vissza ismétlés)
  if (!conv.helloSent) sendHello(conv);

  renderContacts();
  if (activeKey === from.toLowerCase()) renderChat();
}

// A felhasználó elfogadja a partner új kulcsát: ezt jegyezzük meg ezentúl.
keyAcceptButton.addEventListener('click', async () => {
  const conv = activeConversation();
  if (!conv?.pending) return;

  const { jwk } = conv.pending;
  try {
    await savePeerKey(myName, conv.name, jwk);
  } catch (err) {
    console.warn('A partner kulcsának mentése nem sikerült:', err);
  }
  await establish(conv, jwk);
  conv.trust = 'known';
  conv.messages.push({ kind: 'system', text: 'Az új kulcs elfogadva.' });

  renderContacts();
  renderChat();
});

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

  // Aki kilépett, annak a beszélgetése és a közös kulcsa megszűnik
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
  keyPair = null;
  myPublicJwk = null;
  onlineUsers = [];
  activeKey = null;
  conversations.clear();
  loginPassword.value = '';
  showLogin();
}

async function handleServerMessage(event) {
  const msg = JSON.parse(event.data);

  switch (msg.type) {
    case 'login-ok': {
      const identity = await loadOrCreateIdentity(msg.name);
      keyPair = identity.keyPair;
      myPublicJwk = identity.publicJwk;
      myName = msg.name;
      loginPassword.value = '';
      loginError.textContent = '';
      setAuthBusy(false);
      showApp();
      renderContacts();
      renderChat();
      break;
    }
    case 'login-error':
      setAuthBusy(false);
      loginError.textContent = LOGIN_ERRORS[msg.reason] ?? 'Sikertelen belépés.';
      break;
    case 'users':
      if (myName === null) break;
      onlineUsers = msg.users.filter((n) => n.toLowerCase() !== myName.toLowerCase());
      syncConversations();
      break;
    case 'hello':
      if (!keyPair) break;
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
  // nem előzheti meg egymást (és a login-ok utáni kulcsbetöltés sem).
  let queue = Promise.resolve();

  socket.addEventListener('open', () => setConnection(true));

  socket.addEventListener('message', (event) => {
    queue = queue
      .then(() => handleServerMessage(event))
      .catch((err) => console.warn('Hibás üzenet érkezett:', err));
  });

  socket.addEventListener('close', (event) => {
    const wasLoggedIn = myName !== null;
    resetSession();
    setAuthBusy(false);
    setConnection(false);
    if (event.code === 1008) {
      loginError.textContent = 'Túl sok sikertelen próbálkozás, próbáld újra egy kis idő múlva.';
    } else if (wasLoggedIn) {
      loginError.textContent = 'A kapcsolat megszakadt, jelentkezz be újra.';
    }
    setTimeout(connect, 2000); // újracsatlakozás 2 mp múlva
  });
}

// --- Űrlapok ---

function submitAuth(type) {
  if (socket?.readyState !== WebSocket.OPEN) {
    loginError.textContent = 'Nincs kapcsolat a szerverrel.';
    return;
  }
  loginError.textContent = '';
  setAuthBusy(true);
  sendJson({ type, name: loginName.value.trim(), password: loginPassword.value });
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitAuth('login');
});

registerButton.addEventListener('click', () => {
  if (loginForm.reportValidity()) submitAuth('register');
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

connect();