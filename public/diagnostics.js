const $=id=>document.getElementById(id);
const el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e};
const n=(x,d=2)=>x===null||x===undefined||!Number.isFinite(x)?'—':Number(x).toFixed(d);
const usd=x=>x===null||!Number.isFinite(x)?'—':(x>=0?'+':'')+x.toFixed(2)+'$';
const pct=x=>x===null||!Number.isFinite(x)?'—':(x*100).toFixed(1)+'%';
const sg=x=>x>0?'pos':x<0?'neg':'';
function table(heads,rows){const sc=el('div','sc'),t=el('table'),h=el('tr');heads.forEach(x=>h.appendChild(el('th','',x)));t.appendChild(h);
 for(const r of rows){const tr=el('tr');r.forEach(c=>{const td=el('td',(typeof c==='object'&&c.cls?c.cls:'')+' '+(typeof c==='object'&&c.num?'n':''),typeof c==='object'?c.t:c);tr.appendChild(td)});t.appendChild(tr)}
 sc.appendChild(t);return sc}
const N=(t,cls)=>({t,num:true,cls:cls||''});
function sumRow(label,a){return [label,N(a.trades),N(pct(a.winRate)),N(n(a.profitFactor)),N(usd(a.grossPnl),sg(a.grossPnl)),N(usd(a.costsUsd?-a.costsUsd:0),'neg'),N(usd(a.netPnl),sg(a.netPnl)),N(usd(a.expectancyNet),sg(a.expectancyNet)),N(n(a.avgR,3)+'R',sg(a.avgR)),N(n(a.avgCostR,3)+'R')]}
const SH=['','עסקאות','הצלחה','Profit Factor','ברוטו','עלויות','נטו','תוחלת נטו','R ממוצע','עלות ממוצעת']
function renderSample(title,note,s){
 const box=el('section','c');box.appendChild(el('h2','',title));
 const r=s.reconciliation,line=el('div','mut');
 const b=el('span','badge '+(r.checked?(r.ok?'ok':'bad'):'warn'),r.checked?(r.ok?'התאמה מלאה לסטטיסטיקת הבדיקה':'אי התאמה לסטטיסטיקת הבדיקה'):'הרשימה קוצצה, לא נבדקה התאמה');
 line.appendChild(b);line.appendChild(document.createTextNode(` ${s.period.from.slice(0,10)} עד ${s.period.to.slice(0,10)} · ${r.tradesInList} עסקאות ברשימה מתוך ${r.tradesInStats} · סכום נטו ${usd(r.sumNet)} מול ${usd(r.statsNet)}`));
 box.appendChild(line);if(note)box.appendChild(el('div','mut',note));
 const T=s.summary.total,kv=el('div','kv');
 for(const [k,v] of [['סטופ ממוצע (פיפס)',n(T.avgSlPips,1)],['ספרד כולל',usd(-T.spreadUsd)],['החלקה כוללת',usd(-T.slipUsd)],['עמלה כוללת',usd(-T.commissionUsd)],['ברוטו לפני עלויות',usd(T.grossPnl)],['נטו אחרי עלויות',usd(T.netPnl)]]){const d=el('div');d.appendChild(el('span','',k));d.appendChild(document.createTextNode(v));kv.appendChild(d)}
 box.appendChild(kv);
 box.appendChild(el('h3','','סיכום לפי כיוון ויציאה'));
 box.appendChild(table(SH,[...s.summary.bySide.map(x=>sumRow(x.side==='BUY'?'קנייה':'מכירה',x)),...s.summary.byReason.map(x=>sumRow(x.reasonCode==='TP'?'Take Profit':'Stop Loss',x))]));
 box.appendChild(el('h3','','סיכום לפי שעת כניסה (UTC)'));
 box.appendChild(table(SH,s.summary.byHour.map(x=>sumRow(String(x.hourUtc).padStart(2,'0')+':00',x))));
 box.appendChild(el('h3','','כל העסקאות (מהבדיקה עצמה)'));
 box.appendChild(table(['#','כניסה (UTC)','כיוון','מחיר כניסה','מחיר יציאה','יציאה','ברוטו','ספרד','החלקה','עמלה','נטו','סטופ פיפס','ספרד פיפס','החלקה פיפס','R'],
  s.trades.map(t=>[N(t.n),t.entryTime.slice(0,16).replace('T',' '),t.side==='BUY'?'קנייה':'מכירה',N(n(t.entryFill,5)),N(n(t.exitFill,5)),t.reason,N(usd(t.grossPnl),sg(t.grossPnl)),N(usd(-t.spreadUsd),'neg'),N(usd(-t.slipUsd),'neg'),N(usd(-t.commissionUsd),'neg'),N(usd(t.netPnl),sg(t.netPnl)),N(n(t.slPips,1)),N(n(t.spreadPips,2)),N(n(t.slipPips,2)),N(n(t.rMult,2),sg(t.rMult))])));
 return box}
async function load(){const root=$('root');root.textContent='';
 let j;try{const r=await fetch('/api/validation/trades',{cache:'no-store'});j=await r.json()}catch(e){root.appendChild(el('div','c neg','שרת לא זמין'));return}
 if(!j.available){const c=el('div','c');c.appendChild(el('span','badge warn','אין נתונים'));c.appendChild(el('div','',j.message||''));root.appendChild(c);return}
 const h=el('div','c mut',`מקור: ${j.source} · ${j.candles} נרות · הורץ ${new Date(j.at).toLocaleString('he-IL')} · נקודת החלוקה ${j.cutTime.slice(0,16).replace('T',' ')}`);root.appendChild(h);
 root.appendChild(renderSample('מדגם פנימי','',j.inSample));
 root.appendChild(renderSample('מדגם חיצוני','לתיאור בלבד. אין להשתמש בו לכוונון.',j.outOfSample));
 const nb=el('div','c');j.notes.forEach(t=>nb.appendChild(el('div','mut','• '+t)));root.appendChild(nb)}
load();
