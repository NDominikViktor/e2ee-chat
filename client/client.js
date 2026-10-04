// client/client.js
// WebSocket kapcsolat kezelése és az üzenetek megjelenítése.
// Egyelőre plaintext: a titkosítás később, a küldés és fogadás pontján kerül be.

const messagesEl = document.getElementById('messages');
const form = document.getElementById('form');
const nameInput = document.getElementById('name');
const textInput = document.getElementById('text');
const sendButton = form.querySelector('button');
const statusEl = document.getElementById('status');

let socket = null;

function setStatus(online) {
  statusEl.textContent = online ? 'Kapcsolódva' : 'Nincs kapcsolat';
  statusEl.className = `status ${online ? 'status-online' : 'status-offline'}`;
  sendButton.disabled = !online;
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

function connect() {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${protocol}://${location.host}`);

  socket.addEventListener('open', () => setStatus(true));

  socket.addEventListener('message', (event) => {
    try {
      const { name, text } = JSON.parse(event.data);
      addMessage(String(name), String(text));
    } catch {
      console.warn('Értelmezhetetlen üzenet érkezett');
    }
  });

  socket.addEventListener('close', () => {
    setStatus(false);
    setTimeout(connect, 2000); // újracsatlakozás 2 mp múlva
  });
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!socket || socket.readyState !== WebSocket.OPEN) return;

  const name = nameInput.value.trim();
  const text = textInput.value.trim();
  if (!name || !text) return;

  socket.send(JSON.stringify({ name, text }));
  addMessage(name, text, true); // a saját üzenetet közvetlenül mutatjuk
  textInput.value = '';
  textInput.focus();
});

setStatus(false);
connect();