// Papier-Scalper im Browser. Gleiche Regeln wie scalper.py (Phase 1), nur Spielgeld.
// Keine Konten, keine Schlüssel, keine echte Order. Reine Logik ohne Zugriff auf die Seite.

export const CFG = {
  START_CASH: 500,
  FEE: 0.008,            // 0,80 % Taker
  MAX_EXPOSURE: 250,
  DAILY_LOSS: 50,
  EQUITY_HALT: 250,
  PER_PAIR: 125,
  POLL_MS: 5000,
  WARMUP: 8,             // 8 Ticks = 40 s
  LOOKBACK: 6,           // 6 Ticks = 30 s
  MAX_HOLD: 12,          // 12 Ticks = 60 s
  COOLDOWN: 2,
  MOVE_PCT: 0.02,        // 0,02 % Mid-Bewegung
  END_AT: Date.parse("2026-12-13T21:00:00+01:00"),
};
export const PAIRS = ["BTC/EUR", "ETH/EUR"];
// Kraken AssetPairs (öffentlich, abgerufen 06.12.2026): Mindestmenge und Mindestwert je Order
export const META = {
  "BTC/EUR": { ordermin: 0.00006, costmin: 0.45 },
  "ETH/EUR": { ordermin: 0.002, costmin: 0.45 },
};

export const eur = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
export const qfloor = (x) => Math.floor(x * 1e8 + 1e-6) / 1e8;
export const berlinDate = (ms) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const fmt = (v) => v.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function blankDaily(date, startEquity) {
  return { date, start_equity: startEquity, trades: 0, round_trips: 0, fees: 0, gross: 0, net: 0, paused: false };
}
export function newState(now) {
  return {
    v: 1, started_at: now, cash: CFG.START_CASH, equity: CFG.START_CASH, positions: [],
    daily: blankDaily(berlinDate(now), CFG.START_CASH),
    life: { trades: 0, round_trips: 0, fees: 0, gross: 0, net: 0 },
    locked_day: null, lock_reason: null, stopped: false, stop_reason: null,
    trades: [], curve: [[now, CFG.START_CASH]], log: [],
  };
}

export function markEquity(s, quotes) {
  let value = 0;
  for (const p of s.positions) {
    const q = quotes && quotes[p.pair];
    if (!q) { value += eur(p.qty * p.entry_price - p.entry_fee); continue; }
    const gross = q.bid * p.qty;
    value += eur(gross - eur(gross * CFG.FEE));
  }
  s.equity = eur(s.cash + value);
  return s.equity;
}
export const exposure = (s) => eur(s.positions.reduce((a, p) => a + p.entry_total, 0));

function rollDaily(s, now, equity) {
  const today = berlinDate(now);
  if (s.daily.date === today) return;
  s.daily = blankDaily(today, equity);
  if (!s.stopped && s.lock_reason && s.lock_reason.startsWith("Tagesverlust")) { s.locked_day = null; s.lock_reason = null; }
}

function applyStops(s, equity, now) {
  if (s.stopped) return "stopped";
  if (equity <= CFG.EQUITY_HALT) {
    s.stopped = true;
    s.stop_reason = `Gesamt-Stopp: Eigenkapital ${fmt(equity)} € hat die Grenze ${fmt(CFG.EQUITY_HALT)} € erreicht.`;
    s.lock_reason = s.stop_reason;
    return "total";
  }
  const lost = eur(s.daily.start_equity - equity);
  if (lost >= CFG.DAILY_LOSS && !s.daily.paused) {
    s.daily.paused = true;
    s.locked_day = berlinDate(now);
    s.lock_reason = `Tagesverlust ${fmt(lost)} € hat die Grenze ${fmt(CFG.DAILY_LOSS)} € erreicht. Pause bis Mitternacht (Europe/Berlin).`;
    return "daily";
  }
  return null;
}
export function isPaused(s, now) {
  if (s.stopped) return [true, s.stop_reason || "Gesamt-Stopp."];
  if (s.locked_day && s.locked_day === berlinDate(now)) return [true, s.lock_reason || "Pausiert bis Mitternacht."];
  return [false, ""];
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
export function signalLong(hist) {
  const n = CFG.LOOKBACK;
  if (hist.length < n + 1) return { ok: false, chg: null, dip: null, rising: false, reason: "" };
  const mid = hist[hist.length - 1];
  const prev = hist[hist.length - 1 - n];
  const sma = mean(hist.slice(-n));
  const chg = prev ? ((mid - prev) / prev) * 100 : 0;
  const rising = hist.length >= 2 ? mid > hist[hist.length - 2] : false;
  const dip = sma ? ((sma - mid) / sma) * 100 : 0;
  if (rising && chg >= CFG.MOVE_PCT) return { ok: true, chg, dip, rising, reason: `Momentum: Mid in ${n * 5} s um ${chg.toFixed(4)} % gestiegen, letzter Tick steigend (Schwelle ${CFG.MOVE_PCT.toFixed(4)} %).` };
  if (rising && dip >= CFG.MOVE_PCT) return { ok: true, chg, dip, rising, reason: `Mean-Reversion: Mid ${dip.toFixed(4)} % unter dem 30-s-Mittel, letzter Tick steigt.` };
  return { ok: false, chg, dip, rising, reason: "" };
}

function shouldExit(p, q, hist, now) {
  const held = Math.floor((now - p.opened_ms) / CFG.POLL_MS);
  if (held >= CFG.MAX_HOLD) return [true, p.gap ? "Position zum aktuellen Bid geschlossen (Seite war zwischendurch nicht aktiv)." : `Maximale Haltedauer ${CFG.MAX_HOLD * 5} s erreicht.`];
  if (hist.length >= CFG.LOOKBACK) {
    const sma = mean(hist.slice(-CFG.LOOKBACK));
    if (q.mid < sma && hist.length >= 2 && q.mid < hist[hist.length - 2]) return [true, "Gegensignal: Mid unter dem 30-s-Mittel und fallender letzter Tick."];
  }
  const proceeds = q.bid * p.qty;
  const net = eur(proceeds - proceeds * CFG.FEE);
  const netPnl = eur(net - p.entry_total);
  let cap = Math.min(20, eur(p.entry_total * 0.02));
  if (cap < 5) cap = 5;
  if (netPnl <= -cap) return [true, `Stopp: bewerteter Nettoverlust ${fmt(netPnl)} € (Grenze −${fmt(cap)} €).`];
  return [false, ""];
}

function sizeBuy(q, pair, cash, used) {
  const room = CFG.MAX_EXPOSURE - used;
  const budget = Math.min(CFG.PER_PAIR, room, cash);
  if (budget <= 0) return null;
  const qty = qfloor(budget / (q.ask * (1 + CFG.FEE)));
  if (qty < META[pair].ordermin) return null;
  const cost = eur(q.ask * qty), fee = eur(cost * CFG.FEE), total = eur(cost + fee);
  if (total < META[pair].costmin || total > cash || eur(used + total) > CFG.MAX_EXPOSURE) return null;
  return { qty, price: q.ask, cost, fee, total };
}

function closePosition(s, p, bid, reason, now) {
  const gross = eur(bid * p.qty), exitFee = eur(gross * CFG.FEE), netProceeds = eur(gross - exitFee);
  const grossPnl = eur(gross - p.entry_cost), netPnl = eur(netProceeds - p.entry_total);
  s.cash = eur(s.cash + netProceeds);
  s.positions = s.positions.filter((x) => x.id !== p.id);
  for (const b of [s.daily, s.life]) {
    b.trades += 1; b.round_trips += 1; b.fees = eur(b.fees + exitFee); b.gross = eur(b.gross + grossPnl); b.net = eur(b.net + netPnl);
  }
  const fill = { t: now, side: "VERKAUF", pair: p.pair, price: bid, qty: p.qty, fee: exitFee, fee_rt: eur(p.entry_fee + exitFee), gross: grossPnl, net: netPnl, reason };
  s.trades.push(fill);
  return fill;
}
function openPosition(s, q, pair, sz, reason, now) {
  s.cash = eur(s.cash - sz.total);
  s.positions.push({ id: `SC-${now}-${pair}`, pair, qty: sz.qty, entry_price: sz.price, entry_cost: sz.cost, entry_fee: sz.fee, entry_total: sz.total, opened_ms: now, reason });
  for (const b of [s.daily, s.life]) { b.trades += 1; b.fees = eur(b.fees + sz.fee); }
  const fill = { t: now, side: "KAUF", pair, price: sz.price, qty: sz.qty, fee: sz.fee, total: sz.total, gross: null, net: null, reason };
  s.trades.push(fill);
  return fill;
}

// Ein Tick (alle 5 s). rt = Laufzeitdaten ({hist:{pair:[]}, cool:{pair:n}, tickI}) — nicht gespeichert.
export function tick(s, quotes, rt, now) {
  const fills = [], notes = [];
  const note = (t) => { s.log.push({ t: now, text: t }); if (s.log.length > 80) s.log.shift(); notes.push(t); };
  rt.tickI += 1;
  for (const pair of PAIRS) {
    const q = quotes[pair]; q.mid = (q.bid + q.ask) / 2;
    const h = rt.hist[pair]; h.push(q.mid); if (h.length > 60) h.shift();
  }
  if (now >= CFG.END_AT) {
    for (const p of [...s.positions]) fills.push(closePosition(s, p, quotes[p.pair].bid, "Ende der Phase 1 (13.12.2026, 21:00 Europe/Berlin), Position geschlossen.", now));
    s.stopped = true; s.stop_reason = "Automatisches Ende am 13.12.2026, 21:00 Europe/Berlin.";
    markEquity(s, quotes); note(s.stop_reason);
    return { fills, notes };
  }
  let equity = markEquity(s, quotes);
  rollDaily(s, now, equity);
  const startEq = s.daily.start_equity;
  const stop1 = applyStops(s, equity, now);
  if (stop1 && stop1 !== "stopped") note(s.lock_reason);
  const [paused] = isPaused(s, now);
  if (paused && (stop1 === "daily" || stop1 === "total") && s.positions.length) {
    for (const p of [...s.positions]) fills.push(closePosition(s, p, quotes[p.pair].bid, "Position geschlossen, weil eine Stopp-Grenze gegriffen hat.", now));
  } else if (!paused) {
    for (const p of [...s.positions]) {
      const [ex, why] = shouldExit(p, quotes[p.pair], rt.hist[p.pair], now);
      if (ex) { fills.push(closePosition(s, p, quotes[p.pair].bid, why, now)); rt.cool[p.pair] = CFG.COOLDOWN; }
    }
  }
  rt.signals = rt.signals || {};
  for (const pair of PAIRS) rt.signals[pair] = signalLong(rt.hist[pair]);
  if (!paused && rt.tickI >= CFG.WARMUP) {
    let used = exposure(s), cash = eur(s.cash);
    const open = new Set(s.positions.map((p) => p.pair));
    for (const pair of PAIRS) {
      if (rt.cool[pair] > 0) { rt.cool[pair] -= 1; continue; }
      if (open.has(pair)) continue;
      const sg = rt.signals[pair]; if (!sg.ok) continue;
      const sz = sizeBuy(quotes[pair], pair, cash, used);
      if (!sz) { note(`${pair}: Signal ja, aber Größe, Kasse oder Exposition passt nicht.`); continue; }
      fills.push(openPosition(s, quotes[pair], pair, sz, sg.reason, now));
      used = exposure(s); cash = eur(s.cash); open.add(pair);
    }
  }
  equity = markEquity(s, quotes);
  const stop2 = applyStops(s, equity, now);
  if (stop2 && stop2 !== stop1 && stop2 !== "stopped") {
    note(s.lock_reason);
    if (s.positions.length) {
      for (const p of [...s.positions]) fills.push(closePosition(s, p, quotes[p.pair].bid, "Position geschlossen, weil eine Stopp-Grenze gegriffen hat.", now));
      equity = markEquity(s, quotes);
    }
  }
  for (const f of fills) note(f.side === "KAUF" ? `Kauf ${f.pair} ${f.qty} zu ${fmt(f.price)}.` : `Verkauf ${f.pair}: Brutto ${fmt(f.gross)} €, Gebühren ${fmt(f.fee_rt)} €, Netto ${fmt(f.net)} €.`);
  if (s.trades.length > 300) s.trades.splice(0, s.trades.length - 300);
  if (!s.curve.length || now - s.curve[s.curve.length - 1][0] >= 15000 || fills.length) s.curve.push([now, equity]);
  if (s.curve.length > 1500) s.curve.splice(0, s.curve.length - 1500);
  return { fills, notes };
}
