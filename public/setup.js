const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const B={not_configured:['לא מוגדר','bad'],connecting:['מתחבר…','warn'],connected:['מחובר','ok'],stale:['נתונים ישנים','warn'],error:['שגיאה','bad']};
function badge(id,t,c){const e=$(id);e.textContent=t;e.className='badge '+c}
async function load(){
 try{const rr=await fetch('/api/status',{cache:'no-store'});const s=await rr.json();const m=s.marketData;const b=B[m.status]||['?','warn'];
  badge('md-b',b[0],b[1]);
  $('md-d').textContent=m.error?m.error:(m.lastOkAt?'עודכן לאחרונה: '+new Date(m.lastOkAt).toLocaleTimeString('he-IL')+' · השהיית בקשה '+m.latencyMs+'ms · רענון כל '+m.pollSeconds+' שניות':'');
  $('auth-d').textContent=s.demo?'מצב דמו ציבורי: פעיל — האתר פתוח לצפייה ללא סיסמה; איפוס נתונים, הגדרות, עצירת חירום, אירועי חדשות ובדיקות חיצוניות נעולים':'מצב מקומי: כל הפעולות פתוחות (השרת מאזין ל-localhost בלבד)';if(s.admin)$('auth-d').textContent+=s.admin.enabled?(s.admin.signedIn?' · מנהל: מחובר':' · כניסת מנהל: /admin'):' · כניסת מנהל לא הוגדרה';
  const t=s.telegram;badge('tg-b',t.configured?(t.lastError?'שגיאה אחרונה':'מוגדר'):'לא מוגדר',t.configured?(t.lastError?'bad':'ok'):'');
  $('tg-d').textContent=t.lastError?'שגיאה אחרונה: '+t.lastError:(t.lastOkAt?'נשלח בהצלחה לאחרונה: '+new Date(t.lastOkAt).toLocaleString('he-IL'):'');
  badge('wh-b',s.webhook.enabled?'פעיל':'כבוי',s.webhook.enabled?'warn':'');badge('db-b',s.database.ok?'תקין':'שגיאה',s.database.ok?'ok':'bad');$('db-d').textContent='קובץ: '+s.database.file;
 }catch(e){badge('md-b','השרת לא זמין','bad');$('md-d').textContent='לא ניתן להגיע לשרת המקומי: '+e.message}}
$('md-t').onclick=async()=>{$('md-r').textContent='בודק…';
 try{const r=await fetch('/api/test/marketdata',{method:'POST',headers:{'X-Requested-With':'eurusd-ui'}});const j=await r.json();
  $('md-r').innerHTML=j.ok?'<span style="color:var(--g)">הצלחה.</span> מחיר אחרון '+esc(j.price)+' (נר '+esc(j.candleTime)+')':'<span style="color:var(--r)">נכשל:</span> '+esc(j.error||j.status)}
 catch(e){$('md-r').innerHTML='<span style="color:var(--r)">נכשל:</span> '+esc(e.message)}load()};
$('tv-t').onclick=()=>{$('tv-r').textContent='בודק…';const s=document.createElement('script');let done=false;
 const end=(ok,m)=>{if(done)return;done=true;badge('tv-b',ok?'הסקריפט נטען':'נכשל',ok?'ok':'bad');$('tv-r').textContent=m};
 s.src='https://s3.tradingview.com/tv.js';s.onload=()=>end(typeof TradingView!=='undefined','הסקריפט נטען. בדוק בלוח הבקרה שהגרף מוצג.');
 s.onerror=()=>end(false,'הטעינה נכשלה. בדוק חיבור אינטרנט, חוסם פרסומות או חומת אש.');setTimeout(()=>end(false,'חרג מזמן ההמתנה (10 שניות).'),10000);document.head.appendChild(s)};
load();setInterval(load,10000);
$('tg-t').onclick=async()=>{$('tg-r').textContent='שולח…';try{const r=await fetch('/api/test/telegram',{method:'POST',headers:{'X-Requested-With':'eurusd-ui','Content-Type':'application/json'},body:'{}'});const j=await r.json();$('tg-r').innerHTML=j.ok?'<span style="color:var(--g)">נשלח. בדוק את הצ׳אט בטלגרם.</span>':'<span style="color:var(--r)">נכשל:</span> '+esc(j.error||'שגיאה')}catch(e){$('tg-r').innerHTML='<span style="color:var(--r)">נכשל:</span> '+esc(e.message)}load()};
