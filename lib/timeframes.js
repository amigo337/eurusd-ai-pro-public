'use strict';
// Supported timeframes -> Twelve Data interval, candle length (ms), cache TTL (s). Whitelist: user input never reaches the provider URL unchecked.
const TF = {
  M1: { iv: '1min', ms: 60e3, ttl: 60 }, M5: { iv: '5min', ms: 300e3, ttl: 120 }, M15: { iv: '15min', ms: 900e3, ttl: 300 }, M30: { iv: '30min', ms: 1800e3, ttl: 600 },
  H1: { iv: '1h', ms: 3600e3, ttl: 900 }, H4: { iv: '4h', ms: 14400e3, ttl: 1800 }, D1: { iv: '1day', ms: 86400e3, ttl: 3600 },
};
const isTf = (x) => typeof x === 'string' && Object.prototype.hasOwnProperty.call(TF, x);
module.exports = { TF, isTf };
