// server/server.js
// Egyszerű relay szerver: statikus fájlokat szolgál ki a client/ mappából,
// és WebSocket-en továbbítja az üzeneteket a csatlakozott klienseknek.
// A szerver soha nem értelmezi az üzenet tartalmát, csak továbbítja.

import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path'
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.resolve(__dirname, '..', 'client');
const PORT = process.env.PORT || 3000;

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.ico': 'image/x-icon',
};

// --- HTTP: aa klinens fájlok kiszolgálása ---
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

    try{
        const data = await readFile(filePath);
        const type = MIME_TYPES[path.extname(filePath)] ?? 'application/octet-stream';
        res.writeHead(200, {'Content-Type' : type});
        res.end(data);
    } catch{
        res.writeHead(404);
        res.end('Not found');
    }
});

// --- WebSocket: üzenetek továbbítása ---
// maxPayload: 64 KB-nál nagyobb üzenetet a szerver eldob (és bontja a kapcsolatot)
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

wss.on('connection', (ws) => {
    console.log(`Új kapcsolat (${wss.clients.size} csatlakozott)`);

    ws.on('message', (data, isBinary) => {
       // Az üzenetet mindenkinek elküldjük, kivéve a feladónak
       for (const client of wss.clients){
        if(client !== ws && client.readyState === WebSocket.OPEN) {
            client.send(data, {binary: isBinary});
        }
       }
    });

    ws.on('close', () => {
        console.log(`Kapcsolat bontva (${wss.clients.size} csatlakozott)`);
    });

    ws.on('error', (err) => {
        console.error('Websocket hiba:', err.message);
    });
});

server.listen(PORT, () =>{
    console.log(`Szerver fut: http://localhost:${PORT}`);
});