# e2ee-chat

Végpontok között titkosított (E2EE) webes chat alkalmazás.
Szakdolgozat: Chat alkalmazás fejlesztése.

A korábbi kutatás és tervezés dokumentációja:
https://NDominikViktor.github.io/szak_gyak/

## Stack

- Szerver: Node.js + WebSocket (`ws`), csak továbbít, plaintextet nem lát
- Kliens: HTML, CSS, JavaScript
- Titkosítás: WebCrypto API (kliensoldalon)

## Futtatás

    npm install
    npm start