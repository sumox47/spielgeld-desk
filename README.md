# spielgeld-desk

Papier-Scalper im Browser, nur Spielgeld (500 €). Kein echtes Geld, keine Konten, keine Schlüssel, kein Server.

- Live-Kurse und Markt-Trades: öffentliche Kraken-WebSocket `wss://ws.kraken.com/v2` (BTC/EUR, ETH/EUR).
- Simulierte Fills zum echten Bid/Ask, 0,80 % Gebühr je Seite, höchstens 250 € Exposition, Tagesverlust-Stopp 50 €, Gesamt-Stopp bei 250 € Eigenkapital.
- Der Stand liegt nur im `localStorage` des eigenen Browsers. Gehandelt wird nur, solange die Seite offen und aktiv ist.
- Keine Analyse- oder Tracking-Skripte, keine Eingabe persönlicher Daten.

Dateien: `index.html`, `style.css`, `app.js` (Anzeige), `engine.js` (Handelslogik).

Experiment, keine Anlageberatung.
