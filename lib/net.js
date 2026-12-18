'use strict';
// Turn Node's opaque "fetch failed" into a useful, translated reason. Never includes URLs (they may contain secrets).
const HINT = {
  ECONNREFUSED: 'החיבור נדחה', ENOTFOUND: 'לא נמצא שם השרת (בדוק חיבור אינטרנט / DNS)', EAI_AGAIN: 'תקלת DNS זמנית (בדוק חיבור אינטרנט)',
  ETIMEDOUT: 'חריגת זמן ברשת', ECONNRESET: 'החיבור נותק', ENETUNREACH: 'הרשת אינה זמינה (בדוק חיבור אינטרנט)', EHOSTUNREACH: 'השרת אינו נגיש',
  CERT_HAS_EXPIRED: 'בעיית אישור TLS (תאריך המחשב נכון?)', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'בעיית אישור TLS (חומת אש/אנטי-וירוס שמתערבים בחיבור?)', SELF_SIGNED_CERT_IN_CHAIN: 'בעיית אישור TLS (חומת אש/פרוקסי ארגוני?)',
};
function netReason(e) {
  const c = e && e.cause, code = (c && (c.code || (c.errors && c.errors[0] && c.errors[0].code))) || (e && e.code);
  if (!code) return c && c.message ? `שגיאת רשת: ${String(c.message).slice(0, 100)}` : null;
  return `אין חיבור (${code}): ${HINT[code] || 'שגיאת רשת'}`;
}
module.exports = { netReason };
