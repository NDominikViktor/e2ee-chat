// client/client.js
// Regisztráció/belépés, tartós identitáskulcs, kulcs-címtár, irányonkénti kulcsok,
// titkosított üzenetváltás, kézbesítési visszaigazolás, "ír..." jelzés és értesítések.
// A partner publikus kulcsát a szerver címtárából vesszük, így a partnernek nem kell
// online lennie a kulcs levezetéséhez. A szerver csak a címzettet látja, az üzenet
// tartalmát (iv + ciphertext) nem. A visszaigazolás és az "ír..." jelzés is ugyanazon
// a titkosított csatornán megy, mint a szöveges üzenet.

import {
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  deriveSessionKeys,
  encrypt,
  decrypt,
  fingerprint,
} from './crypto.js';
import {
  loadIdentity,
  saveIdentity,
  loadPeerKey,
  savePeerKey,
  loadCounters,
  saveCounters,
} from './keystore.js';
import {
  unlockVault,
  lockVault,
  addMessage,
  loadMessages,
  clearMessages,
  setMessageStatus,
} from './vault.js';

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
const clearHistoryButton = document.getElementById('clear-history');
const messagesEl = document.getElementById('messages');
const typingEl = document.getElementById('typing');
const form = document.getElementById('form');
const textInput = document.getElementById('text');
const sendButton = form.querySelector('button');
const optSound = document.getElementById('opt-sound');
const optTyping = document.getElementById('opt-typing');
const notifyButton = document.getElementById('notify-btn');

const DEFAULT_PLACEHOLDER = 'Írj üzenetet...';
const TYPING_INTERVAL = 3000; // ennyi időnként küldünk legfeljebb "ír..." jelzést
const TYPING_DISPLAY = 4000;  // ennyi ideig mutatjuk a partner "ír..." jelzését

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
let directory = new Map(); // kisbetűs név -> { name, online, key } (a saját fiókunk nélkül)
let activeKey = null;     // a kiválasztott partner kisbetűs neve
let pendingPassword = ''; // a belépéshez beírt jelszó, csak a helyi titkosító kulcs levezetéséig él

// Beszélgetések: kisbetűs név -> {name, sharedKey, keyId, fingerprint, trust, pending, messages, unread, ...}
const conversations = new Map();

function getConversation(name) {
  const key = name.toLowerCase();
  if (!conversations.has(key)) {
    conversations.set(key, {
      name,
      sharedKey: null, // { sendKey, receiveKey }
      keyId: null,     // a legutóbb feldolgozott partnerkulcs azonosítója
      fingerprint: null,
      trust: null,     // 'new' (első találkozás), 'known' (egyezik), 'changed' (megváltozott)
      pending: null,   // elfogadásra váró új kulcs: { jwk }
      messages: [],    // {kind: 'own' | 'peer' | 'system', text, ts, seq, status}
      unread: 0,
      work: null,                   // a kulcsfeldolgozás sorba állítására
      historyPromise: null,         // az előzmény betöltése (egyszer fut le beszélgetésenként)
      counters: null,               // { epoch, sent, received }, az üzenetszámlálók
      sendChain: Promise.resolve(), // a küldések sorba állítására
      typingUntil: 0,               // a partner "ír..." jelzésének lejárata
      typingTimer: null,
      lastTypingSent: 0,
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

function keyIdOf(jwk) {
  return `${jwk.x}.${jwk.y}`;
}

// --- Beállítások (csak ebben a böngészőben, a localStorage-ban) ---

function loadOption(name, fallback) {
  try {
    const value = localStorage.getItem(`e2ee-opt-${name}`);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}

function saveOption(name, value) {
  try {
    localStorage.setItem(`e2ee-opt-${name}`, value ? '1' : '0');
  } catch {
    // a beállítás nélkül is működik az alkalmazás
  }
}

// --- Hangjelzés és értesítés ---

let audioCtx = null;

// A böngésző csak felhasználói interakció után engedi a hangot, ezért az első kattintásnál készítjük elő.
function unlockAudio() {
  try {
    audioCtx ??= new AudioContext();
    audioCtx.resume();
  } catch {
    // hangjelzés nélkül is működik
  }
}

function playBeep() {
  if (!optSound.checked) return;
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    const now = audioCtx.currentTime;
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.15, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  } catch {
    // hangjelzés nélkül is működik
  }
}

// Az értesítésben szándékosan csak a feladó neve szerepel, az üzenet szövege nem:
// a lezárt képernyőn megjelenő értesítés ugyanis kiszivárogtathatná a titkosított tartalmat.
function showNotification(conv) {
  if (!document.hidden) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const notification = new Notification('E2EE Chat', {
      body: `${conv.name} új üzenetet küldött`,
      tag: conv.name.toLowerCase(), // egy partnertől érkező értesítések összevonódnak
    });
    notification.onclick = () => {
      window.focus();
      selectPeer(conv.name);
      notification.close();
    };
  } catch (err) {
    console.warn('Az értesítés nem jeleníthető meg:', err);
  }
}

function updateNotifyButton() {
  notifyButton.hidden = !('Notification' in window) || Notification.permission !== 'default';
}

function updateTitle() {
  let total = 0;
  for (const conv of conversations.values()) total += conv.unread;
  document.title = total > 0 ? `(${total}) E2EE Chat` : 'E2EE Chat';
}

// --- Identitáskulcs ---

// Betölti a fiók mentett kulcspárját, ha nincs, újat készít és elmenti.
// Így a kulcs (és az ujjlenyomat) frissítés után is ugyanaz marad.
async function loadOrCreateIdentity(name) {
  try {
    const stored = await loadIdentity(name);
    if (
      stored?.keyPair &&
      stored?.publicJwk &&
      stored.keyPair.privateKey.usages.includes('deriveBits') // a régi (v1) kulcsokat újragenerálja
    ) {
      return stored;
    }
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
  document.title = 'E2EE Chat';
}

function showApp() {
  loginScreen.hidden = true;
  appEl.hidden = false;
  meEl.textContent = myName;
  updateNotifyButton();
}

function formatTime(ts) {
  return new Date(ts).toLocaleString('hu-HU', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// Üzenet kirakása. A tartalmat textContent-tel írjuk be (nem innerHTML),
// így a bejövő szöveg nem tud HTML-ként/scriptként értelmeződni (XSS ellen).
function appendMessage(conv, { kind, text, ts, status }) {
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

  if (ts) {
    const timeEl = document.createElement('span');
    timeEl.className = 'time';
    timeEl.textContent = formatTime(ts);

    // ✓ elküldve, ✓✓ a partner kliense visszafejtette (a régi, állapot nélküli üzeneteknél nincs jelzés)
    if (kind === 'own' && status) {
      const ticks = document.createElement('span');
      ticks.className = status === 'delivered' ? 'ticks delivered' : 'ticks';
      ticks.textContent = status === 'delivered' ? '✓✓' : '✓';
      ticks.title = status === 'delivered' ? 'A partner kliense megkapta' : 'Elküldve';
      timeEl.append(ticks);
    }
    li.append(timeEl);
  }

  messagesEl.append(li);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderContacts() {
  updateTitle();
  contactsEl.replaceChildren();

  if (directory.size === 0) {
    const empty = document.createElement('li');
    empty.className = 'contacts-empty';
    empty.textContent = 'Még nincs más regisztrált felhasználó.';
    contactsEl.append(empty);
    return;
  }

  // Az online felhasználók előre kerülnek, a többi név szerint
  const entries = [...directory.values()].sort(
    (a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)
  );

  for (const user of entries) {
    const key = user.name.toLowerCase();
    const conv = conversations.get(key);

    const li = document.createElement('li');
    li.className = `contact${key === activeKey ? ' active' : ''}${user.online ? ' is-online' : ' is-offline'}`;

    const label = document.createElement('span');
    label.className = 'contact-label';

    const dot = document.createElement('span');
    dot.className = 'dot';

    const marker = conv?.trust === 'changed' ? '⚠️ ' : conv?.sharedKey ? '🔒 ' : '';
    label.append(dot, marker + user.name);
    li.append(label);

    if (conv?.unread > 0) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = conv.unread;
      li.append(badge);
    }

    li.addEventListener('click', () => selectPeer(user.name));
    contactsEl.append(li);
  }
}

function renderTyping() {
  const conv = activeConversation();
  const on = Boolean(conv) && conv.typingUntil > Date.now();
  typingEl.hidden = !on;
  if (on) typingEl.textContent = `${conv.name} ír...`;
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
    clearHistoryButton.hidden = true;
    typingEl.hidden = true;
    textInput.disabled = true;
    textInput.placeholder = DEFAULT_PLACEHOLDER;
    sendButton.disabled = true;
    return;
  }

  clearHistoryButton.hidden = false;

  const peer = directory.get(activeKey);
  const peerOnline = peer?.online === true;
  const hasKey = Boolean(peer?.key);
  const secure = conv.sharedKey !== null;
  const changed = conv.trust === 'changed';

  peerNameEl.textContent = conv.name;

  if (changed) {
    chatStatusEl.textContent = 'Kulcs megváltozott!';
    chatStatusEl.className = 'status status-offline';
  } else if (!hasKey) {
    chatStatusEl.textContent = 'Nincs kulcs';
    chatStatusEl.className = 'status status-waiting';
  } else {
    chatStatusEl.textContent = secure ? 'Titkosított' : 'Kulcs ellenőrzése...';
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
  } else if (!hasKey) {
    fingerprintEl.textContent =
      'Ez a felhasználó még nem töltött fel kulcsot (még nem lépett be az új verzióval).';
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

  // Offline partnernek is lehet írni: a szerver eltárolja, és belépéskor kézbesíti
  textInput.disabled = !secure;
  sendButton.disabled = !secure;
  textInput.placeholder =
    secure && !peerOnline ? 'A partner offline, az üzenet később érkezik meg' : DEFAULT_PLACEHOLDER;

  for (const m of conv.messages) appendMessage(conv, m);
  renderTyping();
}

// --- Partner kulcsa (címtár + trust on first use) ---

function persistCounters(conv) {
  saveCounters(myName, conv.name, conv.counters).catch((err) =>
    console.warn('A számlálók mentése nem sikerült:', err)
  );
}

// A partner kulcsából irányonkénti kulcsokat és ujjlenyomatot készít, a beszélgetés biztonságossá válik.
async function establish(conv, jwk) {
  const peerKey = await importPublicKey(jwk);
  conv.sharedKey = await deriveSessionKeys(keyPair.privateKey, peerKey, myPublicJwk, jwk);
  conv.fingerprint = await fingerprint(myPublicJwk, jwk);
  conv.keyId = keyIdOf(jwk);
  conv.pending = null;

  // A számlálók a kulcspárhoz tartoznak: más kulcsnál nulláról indulnak
  const epoch = `${keyIdOf(myPublicJwk)}|${keyIdOf(jwk)}`;
  let stored = null;
  try {
    stored = (await loadCounters(myName, conv.name)) ?? null;
  } catch (err) {
    console.warn('A számlálók betöltése nem sikerült:', err);
  }
  conv.counters = stored?.epoch === epoch ? { ...stored } : { epoch, sent: 0, received: 0 };
}

// Megnézi a címtárban a partner kulcsát, és összeveti a korábban elmentettel.
async function processPeerKey(conv) {
  if (!myName || !keyPair) return;

  const jwk = directory.get(conv.name.toLowerCase())?.key;
  if (!jwk) return; // még nem töltött fel kulcsot
  if (conv.keyId === keyIdOf(jwk)) return; // ezt a kulcsot már feldolgoztuk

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
    conv.keyId = keyIdOf(jwk);
    return;
  }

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

// A feldolgozásokat beszélgetésenként sorba állítjuk, így nem futhatnak egymásra.
function ensurePeerKey(conv) {
  conv.work = (conv.work ?? Promise.resolve())
    .then(() => processPeerKey(conv))
    .catch((err) => console.warn('A partner kulcsának feldolgozása nem sikerült:', err));
  return conv.work;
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

// --- Előzmény ---

// A beszélgetés mentett előzményének betöltése, a memóriában lévő üzenetek elé.
// Beszélgetésenként csak egyszer fut le, és minden mentés előtt meg kell várni,
// így nem keletkezhet duplikáció.
function loadHistory(conv) {
  conv.historyPromise ??= (async () => {
    try {
      const stored = await loadMessages(myName, conv.name);
      const history = stored.map(({ kind, text, ts, seq, status }) => ({ kind, text, ts, seq, status }));
      conv.messages = [...history, ...conv.messages];
    } catch (err) {
      console.warn('Az előzmény betöltése nem sikerült:', err);
    }
  })();
  return conv.historyPromise;
}

// Üzenet mentése az előzménybe (rendszerüzeneteket nem mentünk).
function persist(conv, entry) {
  if (entry.kind === 'system') return;
  addMessage(myName, conv.name, entry).catch((err) =>
    console.warn('Az üzenet mentése nem sikerült:', err)
  );
}

// Az aktív beszélgetés előzményének törlése
clearHistoryButton.addEventListener('click', async () => {
  const conv = activeConversation();
  if (!conv) return;
  if (!confirm(`Biztosan törlöd az előzményt ${conv.name} partnerrel? Ez nem vonható vissza.`)) return;

  await loadHistory(conv);
  try {
    await clearMessages(myName, conv.name);
  } catch (err) {
    console.warn('Az előzmény törlése nem sikerült:', err);
    return;
  }
  conv.messages = [];
  renderChat();
});

// --- Küldés ---

// Titkosított adat küldése egy partnernek. A szöveges üzenet, a visszaigazolás és az "ír..."
// jelzés ugyanazt az utat járja: a küldések sorba állítva, egyetlen sorszám-számlálóval mennek,
// így a fogadó csak növekvő sorszámot fogad el. Az onSent a küldés után azonnal lefut.
function sendEncrypted(conv, payload, onSent) {
  const task = conv.sendChain
    .then(async () => {
      await loadHistory(conv);
      if (!conv.sharedKey) return null; // közben megváltozott a partner kulcsa

      const n = conv.counters.sent + 1;
      const encrypted = await encrypt(conv.sharedKey.sendKey, JSON.stringify({ ...payload, n }));
      conv.counters.sent = n;
      persistCounters(conv); // előbb mentjük, mint hogy elküldjük, így egy sorszám sosem használódik kétszer
      sendJson({ type: 'message', to: conv.name, ...encrypted });
      onSent?.(n);
      return n;
    })
    .catch((err) => {
      console.warn('A küldés nem sikerült:', err);
      return null;
    });
  conv.sendChain = task;
  return task;
}

// --- Beszélgetés kiválasztása ---

async function selectPeer(name) {
  const conv = getConversation(name);
  activeKey = name.toLowerCase();
  conv.unread = 0;
  renderContacts();
  renderChat();
  textInput.focus();

  await Promise.all([loadHistory(conv), ensurePeerKey(conv)]);
  if (activeKey === name.toLowerCase()) {
    renderContacts();
    renderChat();
  }
}

// --- Fogadás ---

// A partner jelezte, hogy a kliense visszafejtette a seq sorszámú üzenetünket.
function markDelivered(conv, seq) {
  // A legutóbbi ilyen sorszámú saját üzenet: a sorszámok kulcscserénél újraindulnak
  for (let i = conv.messages.length - 1; i >= 0; i--) {
    const m = conv.messages[i];
    if (m.kind === 'own' && m.seq === seq) {
      if (m.status !== 'delivered') {
        m.status = 'delivered';
        setMessageStatus(myName, conv.name, seq, 'delivered').catch((err) =>
          console.warn('Az állapot mentése nem sikerült:', err)
        );
        if (activeKey === conv.name.toLowerCase()) renderChat();
      }
      return;
    }
  }
}

function showTyping(conv) {
  conv.typingUntil = Date.now() + TYPING_DISPLAY;
  clearTimeout(conv.typingTimer);
  conv.typingTimer = setTimeout(() => {
    conv.typingUntil = 0;
    if (activeKey === conv.name.toLowerCase()) renderTyping();
  }, TYPING_DISPLAY);
  if (activeKey === conv.name.toLowerCase()) renderTyping();
}

async function handleEncryptedMessage({ from, iv, ciphertext, ts }) {
  const conv = getConversation(String(from));
  await ensurePeerKey(conv); // ha még nem beszéltünk, a kulcsot a címtárból vesszük
  await loadHistory(conv);   // az előzmény előbb töltődjön be, mint az új üzenet mentése

  const time = typeof ts === 'number' ? ts : Date.now();
  const entries = [];
  let incoming = null; // a beérkezett szöveges üzenet sorszáma (erre küldünk visszaigazolást)

  if (!conv.sharedKey) {
    const text = 'Üzenet érkezett, de nem fejthető vissza (a partner kulcsa nem megbízható vagy hiányzik).';
    // Ugyanazt a figyelmeztetést nem ismételjük, még ha a partner több jelzést is küld
    if (conv.messages.at(-1)?.text !== text) entries.push({ kind: 'system', text });
  } else {
    try {
      // A fogadó kulccsal próbálunk visszafejteni: a feladó üzenete ezzel a kulccsal van titkosítva,
      // a visszatükrözött (a saját küldő kulcsunkkal titkosított) üzenet viszont hibát ad.
      const plaintext = await decrypt(conv.sharedKey.receiveKey, { iv, ciphertext });
      const data = JSON.parse(plaintext);
      const n = data.n;
      if (!Number.isSafeInteger(n) || n < 1) throw new Error('Érvénytelen sorszám');

      if (n <= conv.counters.received) {
        entries.push({
          kind: 'system',
          text: 'Egy korábbi üzenet ismételten megérkezett (újrajátszás gyanúja), az üzenetet eldobtuk.',
        });
      } else {
        if (n > conv.counters.received + 1) {
          entries.push({
            kind: 'system',
            text: 'Egy vagy több üzenet hiányzik a sorból (elveszhettek vagy a szerver eldobta őket).',
          });
        }
        conv.counters.received = n;
        persistCounters(conv);

        if (Number.isSafeInteger(data.ack)) {
          markDelivered(conv, data.ack); // visszaigazolás a saját üzenetünkről
        } else if (data.typing === true) {
          showTyping(conv); // a partner éppen ír
        } else if (typeof data.text === 'string') {
          entries.push({ kind: 'peer', text: data.text, ts: time });
          incoming = n;
        }
      }
    } catch {
      entries.push({ kind: 'system', text: 'Egy üzenetet nem sikerült visszafejteni.' });
    }
  }

  const active = activeKey === conv.name.toLowerCase();
  const seen = active && !document.hidden; // látja-e a felhasználó az üzenetet

  if (incoming !== null) {
    conv.typingUntil = 0; // az üzenet megérkezett, az "ír..." jelzés lejárt
    clearTimeout(conv.typingTimer);
    if (active) renderTyping();
  }

  for (const entry of entries) {
    conv.messages.push(entry);
    persist(conv, entry);
    if (active) appendMessage(conv, entry);
  }

  if (entries.length > 0 && !seen) {
    conv.unread += 1;
    renderContacts();
  }

  if (incoming !== null) {
    // Visszaigazolás a feladónak: a kliens visszafejtette az üzenetet (a szerver ebből nem lát semmit)
    sendEncrypted(conv, { ack: incoming });
    if (!seen) {
      playBeep();
      showNotification(conv);
    }
  }
}

// --- Címtár frissítése ---

async function handleUsers(list) {
  directory = new Map(
    list
      .filter((u) => u.name.toLowerCase() !== myName.toLowerCase())
      .map((u) => [u.name.toLowerCase(), u])
  );

  // Ha egy partner kulcsa közben megváltozott, azt a már megnyitott beszélgetéseknél is észrevesszük
  await Promise.all([...conversations.values()].map((conv) => ensurePeerKey(conv)));

  renderContacts();
  renderChat();
}

// --- Kapcsolat ---

function resetSession() {
  myName = null;
  pendingPassword = '';
  lockVault();
  keyPair = null;tity
  myPublicJwk = null;
  directory = new Map();
  activeKey = null;
  for (const conv of conversations.values()) clearTimeout(conv.typingTimer);
  conversations.clear();
  loginPassword.value = '';
  showLogin();
}

async function handleServerMessage(event) {
  const msg = JSON.parse(event.data);

  switch (msg.type) {
    case 'login-ok': {
      const identity = await loadOrCreateIdentity(msg.name);
      // A helyi előzmény titkosító kulcsa a jelszóból készül, és csak a memóriában él
      try {
        const { reset } = await unlockVault(msg.name, pendingPassword);
        if (reset) {
          alert('A helyi előzmény egy korábbi jelszóval készült, ezért nem olvasható. Új előzmény indul.');
        }
      } catch (err) {
        console.warn('A helyi előzmény feloldása nem sikerült, az előzmény ki van kapcsolva:', err);
      }
      pendingPassword = '';
      keyPair = identity.keyPair;
      myPublicJwk = identity.publicJwk;
      myName = msg.name;
      loginPassword.value = '';
      loginError.textContent = '';
      setAuthBusy(false);
      showApp();
      renderContacts();
      renderChat();
      // A publikus kulcs feltöltése a címtárba (a privát kulcs nem hagyja el a böngészőt)
      sendJson({ type: 'publish-key', key: myPublicJwk });
      break;
    }
    case 'login-error':
      setAuthBusy(false);
      pendingPassword = '';
      loginError.textContent = LOGIN_ERRORS[msg.reason] ?? 'Sikertelen belépés.';
      break;
    case 'key-error':
      console.warn('A szerver elutasította a publikus kulcsot:', msg.reason);
      break;
    case 'users':
      if (myName === null) break;
      await handleUsers(msg.users);
      break;
    case 'message':
      await handleEncryptedMessage(msg);
      break;
    case 'delivery-error': {
      const conv = conversations.get(String(msg.to).toLowerCase());
      if (conv) {
        const texts = {
          'queue-full': 'Az üzenet nem lett elmentve, a partner üzenetsora megtelt.',
          'sender-limit': 'Túl sok olvasatlan üzenetet küldtél ennek a partnernek, várj amíg elolvasta.',
          unknown: 'Az üzenet nem kézbesíthető, ismeretlen címzett.',
        };
        const entry = { kind: 'system', text: texts[msg.reason] ?? 'Az üzenet nem kézbesíthető.' };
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

  // Az üzeneteket sorban dolgozzuk fel, így a login-ok utáni kulcsbetöltés és a
  // gyors egymásutáni üzenetek nem előzhetik meg egymást.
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

// --- Űrlapok és események ---

function submitAuth(type) {
  if (socket?.readyState !== WebSocket.OPEN) {
    loginError.textContent = 'Nincs kapcsolat a szerverrel.';
    return;
  }
  loginError.textContent = '';
  setAuthBusy(true);
  pendingPassword = loginPassword.value;
  sendJson({ type, name: loginName.value.trim(), password: loginPassword.value });
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitAuth('login');
});

registerButton.addEventListener('click', () => {
  if (loginForm.reportValidity()) submitAuth('register');
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const conv = activeConversation();
  if (!conv?.sharedKey) return;

  const text = textInput.value.trim();
  if (!text) return;

  textInput.value = '';
  textInput.focus();
  conv.lastTypingSent = 0;

  sendEncrypted(conv, { text }, (n) => {
    const entry = { kind: 'own', text, ts: Date.now(), seq: n, status: 'sent' };
    conv.messages.push(entry);
    persist(conv, entry);
    if (activeKey === conv.name.toLowerCase()) appendMessage(conv, entry); // a saját üzenetet közvetlenül mutatjuk
  });
});

// "Ír..." jelzés: gépelés közben legfeljebb néhány másodpercenként, csak online partnernek
// (egy offline partner üzenetsorába felesleges jelzéseket nem teszünk).
textInput.addEventListener('input', () => {
  if (!optTyping.checked || !textInput.value.trim()) return;
  const conv = activeConversation();
  if (!conv?.sharedKey || directory.get(activeKey)?.online !== true) return;

  const now = Date.now();
  if (now - conv.lastTypingSent < TYPING_INTERVAL) return;
  conv.lastTypingSent = now;
  sendEncrypted(conv, { typing: true });
});

// Ha a felhasználó visszatér a fülre, az aktív beszélgetés üzeneteit láttnak tekintjük
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const conv = activeConversation();
  if (conv && conv.unread > 0) {
    conv.unread = 0;
    renderContacts();
  }
});

notifyButton.addEventListener('click', async () => {
  try {
    await Notification.requestPermission();
  } catch (err) {
    console.warn('Az értesítési engedély kérése nem sikerült:', err);
  }
  updateNotifyButton();
});

optSound.addEventListener('change', () => saveOption('sound', optSound.checked));
optTyping.addEventListener('change', () => saveOption('typing', optTyping.checked));
document.addEventListener('click', unlockAudio, { once: true });

// --- Indulás ---

optSound.checked = loadOption('sound', true);
optTyping.checked = loadOption('typing', true);
updateNotifyButton();
connect();