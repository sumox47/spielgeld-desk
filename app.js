// SPIELGELD-DESK: Papier-Scalper im Browser. Nur Spielgeld. Keine Konten, keine Schlüssel, kein Server.
import { CFG, PAIRS, newState, tick, markEquity, exposure, isPaused, berlinDate } from "./engine.js";

const KEY = "spielgeld-desk-v1";
const LOCK = "spielgeld-desk-lock";
const TAB = Math.random().toString(36).slice(2);
const $ = (id) => document.getElementById(id);
const nf = (v, d = 2) => (v == null || isNaN(v)) ? "—" : Number(v).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn = (v, d = 2) => (v > 0 ? "+" : v < 0 ? "−" : "") + nf(Math.abs(v), d);
const tB = (ms) => new Date(ms).toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin", hour12: false });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---------- Zustand ----------
function load() {
  try { const j = JSON.parse(localStorage.getItem(KEY)); if (j && j.v === 1 && typeof j.cash === "number") return j; } catch {}
  return null;
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {} }
let S = load() || newState(Date.now());
if (S.positions.length) S.positions.forEach((p) => { p.gap = true; }); // nach Neuladen: Position beim nächsten Tick schließen
const RT = { hist: { "BTC/EUR": [], "ETH/EUR": [] }, cool: { "BTC/EUR": 0, "ETH/EUR": 0 }, tickI: 0, signals: {} };
const M = { tick: {}, prev: {}, ohlc: { "BTC/EUR": new Map(), "ETH/EUR": new Map() }, tapeN: 0, wsOk: false, wsLast: 0, leader: true };
save();

// ---------- Kraken-WebSocket ----------
function connect() {
  const ws = new WebSocket("wss://ws.kraken.com/v2");
  ws.onopen = () => {
    M.wsOk = true; M.wsLast = Date.now();
    ws.send(JSON.stringify({ method: "subscribe", params: { channel: "ticker", symbol: PAIRS } }));
    ws.send(JSON.stringify({ method: "subscribe", params: { channel: "trade", symbol: PAIRS, snapshot: false } }));
    ws.send(JSON.stringify({ method: "subscribe", params: { channel: "ohlc", symbol: PAIRS, interval: 1, snapshot: true } }));
  };
  ws.onmessage = (ev) => {
    M.wsLast = Date.now();
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (!m.data) return;
    if (m.channel === "ticker") m.data.forEach(onTicker);
    else if (m.channel === "trade") m.data.forEach(onTrade);
    else if (m.channel === "ohlc") m.data.forEach(onOhlc);
  };
  ws.onclose = () => { M.wsOk = false; setTimeout(connect, 3000); };
  ws.onerror = () => { try { ws.close(); } catch {} };
}
function onTicker(t) {
  if (typeof t.bid !== "number" || typeof t.ask !== "number") return;
  M.prev[t.symbol] = M.tick[t.symbol]?.last;
  M.tick[t.symbol] = t; M.tick[t.symbol].rx = Date.now();
}
function onOhlc(c) {
  const m = M.ohlc[c.symbol]; if (!m) return;
  m.set(Date.parse(c.interval_begin), c.close);
  if (m.size > 120) { const k = [...m.keys()].sort((a, b) => a - b)[0]; m.delete(k); }
}
function onTrade(t) {
  M.tapeN++; $("tape-n").textContent = M.tapeN.toLocaleString("de-DE") + " EMPFANGEN";
  const row = document.createElement("div"); row.className = "trow " + (t.side === "buy" ? "buy" : "sell");
  row.innerHTML = `<span>${tB(Date.parse(t.timestamp))}</span><span>${esc(t.symbol.replace("/EUR", ""))}</span><span>${t.side === "buy" ? "KAUF" : "VERK"}</span><span>${nf(t.price, 2)}</span><span>${nf(t.qty, 5)}</span>`;
  const tape = $("tape"); tape.prepend(row); while (tape.children.length > 30) tape.lastChild.remove();
}

// ---------- Scalper-Takt (alle 5 s) ----------
function readOther() { const j = load(); if (j) S = j; }
function leaderCheck(now) {
  let lock = null; try { lock = JSON.parse(localStorage.getItem(LOCK)); } catch {}
  if (lock && lock.id !== TAB && now - lock.t < 15000) { M.leader = false; return false; }
  localStorage.setItem(LOCK, JSON.stringify({ id: TAB, t: now })); M.leader = true; return true;
}
function quotesNow(now) {
  const q = {};
  for (const p of PAIRS) {
    const t = M.tick[p]; if (!t || now - t.rx > 20000) return null;
    q[p] = { bid: t.bid, ask: t.ask, last: t.last };
  }
  return q;
}
function scalperTick() {
  const now = Date.now();
  if (!leaderCheck(now)) { readOther(); renderAll(); return; }
  const q = quotesNow(now);
  if (!q) { renderAll(); return; }
  if (S.stopped && !S.positions.length) { renderAll(); return; }
  const res = tick(S, q, RT, now);
  save();
  res.fills.forEach(addFeed);
  renderAll();
}

// ---------- Feed ----------
const seen = new Set(); let first = true;
function addFeed(t) {
  const key = t.t + t.side + t.pair + t.price; if (seen.has(key)) return; seen.add(key);
  const buy = t.side === "KAUF";
  const el = document.createElement("div"); el.className = "fi " + (buy ? "buy" : "sell");
  if (first) el.style.animation = "none";
  const net = t.net == null ? "—" : sgn(t.net) + " €";
  el.innerHTML = `<span class="tag">${t.side}</span><span class="pair">${esc(t.pair)}</span><span class="net ${t.net == null ? "" : t.net < 0 ? "down" : "up"}">${net}</span>
    <span class="m"><span>${tB(t.t)}</span><span>PREIS ${nf(t.price, 2)}</span><span>MENGE ${nf(t.qty, 6)}</span><span>GEBÜHR ${nf(t.fee)} €</span></span>
    <span class="why">${esc(t.reason || "")}</span>`;
  const feed = $("feed"); const ref = feed.querySelector(".fi"); ref ? feed.insertBefore(el, ref) : feed.prepend(el);
  const items = feed.querySelectorAll(".fi"); for (let i = items.length - 1; i >= 25; i--) items[i].remove();
  $("feed-empty").style.display = "none";
}
function syncFeed() {
  const list = S.trades.slice(-25);
  if (!list.length) { $("feed-empty").style.display = "block"; return; }
  list.forEach(addFeed);
}
function feedCount() { $("feed-n").textContent = S.trades.length ? S.trades.length + " TRADES" : ""; }

// ---------- Anzeige ----------
function status() {
  const now = Date.now();
  const [paused, why] = isPaused(S, now);
  if (S.stopped) return ["GESTOPPT", "bad", why];
  if (paused) return ["PAUSE BIS 00:00", "bad", why];
  if (!M.leader) return ["ZWEITER TAB", "ok", "In einem anderen Tab läuft der Scalper schon."];
  const left = Math.max(0, (CFG.WARMUP - RT.tickI) * 5);
  if (RT.tickI < CFG.WARMUP) return [`AUFWÄRMEN NOCH ${left} s`, "ok", "Noch keine Trades. Der Scalper sammelt erst Kurse (40 Sekunden)."];
  const btc = RT.signals["BTC/EUR"], eth = RT.signals["ETH/EUR"];
  const chg = btc && btc.chg != null ? `BTC ${sgn(btc.chg, 3)} %` : "BTC —";
  const chg2 = eth && eth.chg != null ? `ETH ${sgn(eth.chg, 3)} %` : "ETH —";
  const resume = M.resumeAt && now - M.resumeAt < 10000 ? "Seite war im Hintergrund, mache weiter. " : "";
  if (S.positions.length) return ["LÄUFT", "up", resume];
  if ((btc && btc.ok) || (eth && eth.ok)) return ["SIGNAL: KAUF", "up", resume + "Signal erkannt, Order wird zum nächsten Tick geprüft."];
  return ["WARTET AUF SIGNAL", "ok", resume + `Letzte Bewegung in 30 s: ${chg}, ${chg2}. Schwelle 0,02 %.`];
}
function renderAll() {
  const now = Date.now();
  $("clock").textContent = tB(now);
  const wsLive = M.wsOk && now - M.wsLast < 15000;
  const restLive = M.restLast && now - M.restLast < 15000;
  const live = wsLive || restLive;
  const src = wsLive ? "LIVE" : restLive ? "LIVE (REST)" : "GETRENNT";
  $("conn").innerHTML = `KRAKEN : <span class="${live ? "ok" : "bad"}">${src}</span>`;
  const q = quotesNow(now); if (q) markEquity(S, q);
  const net = S.equity - CFG.START_CASH;
  const [st, cls] = status(); const stEl = $("status"); stEl.textContent = st; stEl.className = cls;
  $("v-cash").textContent = nf(S.cash) + " €";
  $("v-net").textContent = sgn(net) + " €"; $("v-net").className = "v " + (net < 0 ? "down" : net > 0 ? "up" : "");
  const feesAll = S.life.fees; $("v-fees").textContent = (feesAll ? "−" : "") + nf(feesAll) + " €";
  const kv = [
    ["EIGENKAPITAL", nf(S.equity) + " €"], ["BRUTTO (NUR KURS)", sgn(S.life.gross) + " €"],
    ["NETTO ZUM START", sgn(net) + " €"], ["TRADES / RUNDEN", `${S.life.trades} / ${S.life.round_trips}`],
    ["OFFEN", `${S.positions.length} · ${nf(exposure(S))} €`], ["START", new Date(S.started_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin", hour12: false, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })],
  ];
  $("kv").innerHTML = kv.map(([k, v]) => `<div class="k">${k}</div><div class="v">${v}</div>`).join("");
  const loss = Math.max(0, S.daily.start_equity - S.equity), exp = exposure(S);
  const bar = (l, v, lim, txt) => `<div class="b"><div class="l"><span>${l}</span><span>${txt}</span></div><div class="bar"><i class="${v / lim > .8 ? "hot" : ""}" style="width:${Math.min(100, v / lim * 100)}%"></i></div></div>`;
  $("bars").innerHTML = bar("EXPOSITION", exp, CFG.MAX_EXPOSURE, `${nf(exp)} / ${nf(CFG.MAX_EXPOSURE, 0)} €`)
    + bar("TAGESVERLUST", loss, CFG.DAILY_LOSS, `${nf(loss)} / ${nf(CFG.DAILY_LOSS, 0)} €`)
    + bar("ABSTAND ZUM GESAMT-STOPP", CFG.START_CASH - S.equity, CFG.START_CASH - CFG.EQUITY_HALT, `${nf(S.equity)} € (Stopp bei ${nf(CFG.EQUITY_HALT, 0)} €)`);
  // Signale und Kurse
  $("sigrows").innerHTML = PAIRS.map((p) => {
    const t = M.tick[p]; if (!t) return `<div class="srow"><div class="sym">${p.slice(0, 3)}</div><div class="meta">warte auf Kraken …</div></div>`;
    const sg = RT.signals[p]; const cls = M.prev[p] == null ? "" : t.last > M.prev[p] ? "up" : t.last < M.prev[p] ? "down" : "";
    const spread = (t.ask - t.bid) / ((t.ask + t.bid) / 2) * 100;
    const warm = RT.tickI < CFG.WARMUP ? `AUFWÄRMEN ${RT.tickI}/${CFG.WARMUP}` : sg && sg.ok ? "SIGNAL: KAUF" : "WARTET AUF SIGNAL";
    const pos = S.positions.find((x) => x.pair === p);
    return `<div class="srow"><div class="sym">${p.slice(0, 3)}</div><div class="last ${cls}">${nf(t.last, 2)}</div>
      <div class="meta"><span>BID ${nf(t.bid, 2)}</span><span>ASK ${nf(t.ask, 2)}</span><span>SPREAD ${nf(spread, 3)} %</span><span>24H ${sgn(t.change_pct)} %</span></div>
      <div class="meta"><span class="pill ${sg && sg.ok ? "on" : ""}">${warm}</span><span>30 s ${sg && sg.chg != null ? sgn(sg.chg, 3) : "—"} %</span><span>UNTER MITTEL ${sg && sg.dip != null ? nf(Math.max(0, sg.dip), 3) : "—"} %</span>${pos ? `<span class="up">POSITION OFFEN ${nf(pos.entry_total)} €</span>` : ""}</div></div>`;
  }).join("");
  $("sig-note").textContent = "ALLE 5 S";
  $("strip").innerHTML = PAIRS.map((p) => {
    const t = M.tick[p]; if (!t) return `<span>${p.slice(0, 3)} <small>warte …</small></span>`;
    const sg = RT.signals[p]; const cls = M.prev[p] == null ? "" : t.last > M.prev[p] ? "up" : t.last < M.prev[p] ? "down" : "";
    const lab = RT.tickI < CFG.WARMUP ? `AUFWÄRMEN ${RT.tickI}/${CFG.WARMUP}` : sg && sg.ok ? "SIGNAL KAUF" : "WARTET AUF SIGNAL";
    return `<span class="${sg && sg.ok && RT.tickI >= CFG.WARMUP ? "on" : ""}">${p.slice(0, 3)} <b class="${cls}">${nf(t.last, 2)}</b><small>${lab}</small></span>`;
  }).join("");
  const stWhy = status()[2];
  $("reset-hint").textContent = stWhy || "";
  feedCount();
  drawChart();
}

// ---------- Chart ----------
let chartPair = "BTC/EUR";
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => {
  chartPair = b.dataset.pair; document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === b)); drawChart();
}));
function drawChart() {
  const c = $("chart"); if (!c.offsetParent) return;
  const dpr = devicePixelRatio || 1, r = c.getBoundingClientRect(), h = 210;
  c.width = Math.max(10, r.width * dpr); c.height = h * dpr; const x = c.getContext("2d"); x.setTransform(dpr, 0, 0, dpr, 0, 0); const w = r.width;
  const map = M.ohlc[chartPair]; const cut = Date.now() - 62 * 60000;
  const pts = [...map.entries()].filter(([t]) => t >= cut).sort((a, b) => a[0] - b[0]).map(([t, v]) => [t + 30000, v]);
  const live = M.tick[chartPair]; if (live) pts.push([Date.now(), live.last]);
  x.fillStyle = "#8a8a8a"; x.font = "11px DejaVu Sans Mono, monospace";
  if (pts.length < 2) { x.fillText("Warte auf Kerzen von Kraken …", 8, 30); return; }
  const trades = S.trades.filter((t) => t.pair === chartPair && t.t >= pts[0][0]);
  const vals = pts.map((p) => p[1]).concat(trades.map((t) => t.price));
  const mn = Math.min(...vals), mx = Math.max(...vals), rg = (mx - mn) || 1;
  const padL = 6, padR = 6, padT = 16, padB = 16, t0 = pts[0][0], t1 = Math.max(pts[pts.length - 1][0], t0 + 60000);
  const X = (t) => padL + (t - t0) / (t1 - t0) * (w - padL - padR), Y = (v) => padT + (1 - (v - mn) / rg) * (h - padT - padB);
  x.strokeStyle = "#1e1e1e"; x.lineWidth = 1; for (let i = 0; i <= 3; i++) { const y = padT + i / 3 * (h - padT - padB); x.beginPath(); x.moveTo(0, y); x.lineTo(w, y); x.stroke(); }
  const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, "rgba(255,153,0,.35)"); g.addColorStop(1, "rgba(255,153,0,0)");
  x.beginPath(); pts.forEach((p, i) => i ? x.lineTo(X(p[0]), Y(p[1])) : x.moveTo(X(p[0]), Y(p[1])));
  x.strokeStyle = "#ff9900"; x.lineWidth = 1.8; x.stroke(); x.lineTo(X(pts[pts.length - 1][0]), h); x.lineTo(X(t0), h); x.fillStyle = g; x.fill();
  if (live) { const ly = Y(live.last); x.setLineDash([3, 3]); x.strokeStyle = "#e8e8e8"; x.beginPath(); x.moveTo(0, ly); x.lineTo(w, ly); x.stroke(); x.setLineDash([]);
    x.fillStyle = "#e8e8e8"; x.font = "bold 11px DejaVu Sans Mono, monospace"; x.textAlign = "right"; x.fillText(nf(live.last, 2), w - 4, ly - 4); }
  trades.forEach((t) => { const px = X(Math.min(t.t, t1)), py = Y(t.price); x.fillStyle = t.side === "KAUF" ? "#3ddc84" : "#ff4d2e"; x.beginPath();
    if (t.side === "KAUF") { x.moveTo(px, py - 8); x.lineTo(px - 6, py + 4); x.lineTo(px + 6, py + 4); } else { x.moveTo(px, py + 8); x.lineTo(px - 6, py - 4); x.lineTo(px + 6, py - 4); }
    x.closePath(); x.fill(); });
  x.fillStyle = "#8a8a8a"; x.font = "10px DejaVu Sans Mono, monospace"; x.textAlign = "left"; x.fillText(nf(mx, 0), 4, 11); x.fillText(nf(mn, 0), 4, h - 3);
  x.textAlign = "right"; x.fillText(tB(t0).slice(0, 5) + " – jetzt", w - 4, 11);
}

// ---------- Neu starten ----------
let armed = 0;
$("reset").addEventListener("click", () => {
  const b = $("reset");
  if (!armed) { armed = setTimeout(() => { armed = 0; b.classList.remove("arm"); b.textContent = "Neu starten mit 500 €"; }, 5000); b.classList.add("arm"); b.textContent = "Sicher? Nochmal tippen"; return; }
  clearTimeout(armed); armed = 0; b.classList.remove("arm"); b.textContent = "Neu starten mit 500 €";
  S = newState(Date.now()); RT.hist = { "BTC/EUR": [], "ETH/EUR": [] }; RT.cool = { "BTC/EUR": 0, "ETH/EUR": 0 }; RT.tickI = 0; RT.signals = {};
  seen.clear(); $("feed").querySelectorAll(".fi").forEach((e) => e.remove()); $("feed-empty").style.display = "block"; save(); renderAll();
});
window.addEventListener("storage", (e) => { if (e.key === KEY && !M.leader) { readOther(); renderAll(); } });

// ---------- REST-Fallback (wenn der WebSocket nichts liefert) ----------
async function restFallback() {
  try {
    const r = await fetch("https://api.kraken.com/0/public/Ticker?pair=XBTEUR,ETHEUR");
    const j = await r.json();
    if ((j.error || []).length) return;
    const name = { XXBTZEUR: "BTC/EUR", XETHZEUR: "ETH/EUR", XBTEUR: "BTC/EUR", ETHEUR: "ETH/EUR" };
    const now = Date.now();
    for (const [k, v] of Object.entries(j.result || {})) {
      const symbol = name[k]; if (!symbol) continue;
      const cur = M.tick[symbol];
      if (cur && cur.rx && now - cur.rx < 8000) continue;
      const last = +v.c[0], open = +v.o;
      onTicker({
        symbol, bid: +v.b[0], ask: +v.a[0], last,
        volume: +v.v[1], vwap: +v.p[1], low: +v.l[1], high: +v.h[1],
        change: last - open, change_pct: open ? ((last - open) / open) * 100 : 0,
      });
    }
    M.restLast = Date.now();
  } catch { /* offline: nächster Versuch in 5 s */ }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  M.resumeAt = Date.now();
  restFallback().then(() => scalperTick());
  renderAll();
});

// ---------- Start ----------
syncFeed(); first = false; renderAll(); connect();
restFallback().then(() => scalperTick());
setInterval(restFallback, CFG.POLL_MS);
setInterval(scalperTick, CFG.POLL_MS);
setInterval(renderAll, 1000);
