'use strict';
// Pure functions. Each uses ONLY the array it is given (no look-ahead possible).
const PIP = 1e-4;
const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const ema = (v, p) => { if (!v.length) return []; const k = 2 / (p + 1), o = [v[0]]; for (let i = 1; i < v.length; i++) o.push(v[i] * k + o[i - 1] * (1 - k)); return o; };
function atr(c, p = 14) {
  const tr = c.map((x, i) => (i ? Math.max(x.h - x.l, Math.abs(x.h - c[i - 1].c), Math.abs(x.l - c[i - 1].c)) : x.h - x.l));
  const o = new Array(c.length).fill(NaN); if (c.length < p) return o;
  let a = tr.slice(0, p).reduce((s, x) => s + x, 0) / p; o[p - 1] = a;
  for (let i = p; i < c.length; i++) { a = (a * (p - 1) + tr[i]) / p; o[i] = a; }
  return o;
}
function rsi(v, p = 14) {
  const o = new Array(v.length).fill(NaN); if (v.length <= p) return o;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) { const d = v[i] - v[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= p; l /= p; o[p] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = p + 1; i < v.length; i++) { const d = v[i] - v[i - 1]; g = (g * (p - 1) + Math.max(d, 0)) / p; l = (l * (p - 1) + Math.max(-d, 0)) / p; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
  return o;
}
// Pivot highs/lows confirmed by k candles on each side (so the last k candles can never be a pivot).
function swings(c, k = 3) {
  const H = [], L = [];
  for (let i = k; i < c.length - k; i++) {
    let hi = true, lo = true;
    for (let j = 1; j <= k; j++) {
      if (!(c[i].h > c[i - j].h && c[i].h >= c[i + j].h)) hi = false;
      if (!(c[i].l < c[i - j].l && c[i].l <= c[i + j].l)) lo = false;
    }
    if (hi) H.push({ i, p: c[i].h }); if (lo) L.push({ i, p: c[i].l });
  }
  return { H, L };
}
function macd(v, f = 12, sl = 26, sg = 9) {
  const ef = ema(v, f), es = ema(v, sl), line = ef.map((x, i) => x - es[i]), sig = ema(line, sg);
  return { line, signal: sig, hist: line.map((x, i) => x - sig[i]) };
}
// Indicator snapshot for any timeframe. Uses only the candles given (last one is treated as the latest CLOSED candle).
function snapshot(c) {
  if (!c || c.length < 60) return null;
  const n = c.length - 1, cl = c.map((k) => k.c), e20 = ema(cl, 20), e50 = ema(cl, 50), e200 = ema(cl, 200), A = atr(c, 14), R = rsi(cl, 14), M = macd(cl), sw = swings(c, 3);
  const res = sw.H.filter((q) => q.p > cl[n]).slice(-1)[0], sup = sw.L.filter((q) => q.p < cl[n]).slice(-1)[0];
  const vr = A[n] / median(A.slice(-100)), trend = e20[n] > e50[n] ? 'up' : e20[n] < e50[n] ? 'down' : 'flat';
  const votes = [e20[n] > e50[n] ? 1 : -1, R[n] > 55 ? 1 : R[n] < 45 ? -1 : 0, M.hist[n] > 0 ? 1 : -1, cl[n] > e200[n] ? 1 : -1];
  const sentiment = votes.reduce((a, b) => a + b, 0) / votes.length;
  return { price: cl[n], rsi: R[n], macd: M.line[n], macdSignal: M.signal[n], macdHist: M.hist[n], ema20: e20[n], ema50: e50[n], ema200: e200[n], ema200Reliable: c.length >= 200, atrPips: A[n] / PIP, volRatio: vr, volatility: vr > 1.8 ? 'high' : vr < 0.6 ? 'low' : 'normal', trend, resistance: res ? res.p : null, support: sup ? sup.p : null, sentiment, sentimentLabel: sentiment > 0.25 ? 'BULLISH' : sentiment < -0.25 ? 'BEARISH' : 'NEUTRAL' };
}
module.exports = { PIP, clamp, median, ema, atr, rsi, macd, swings, snapshot };
