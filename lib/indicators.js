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
module.exports = { PIP, clamp, median, ema, atr, rsi, swings };
