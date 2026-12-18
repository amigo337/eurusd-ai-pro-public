const $=id=>document.getElementById(id),PIP=1e-4;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(url,body){const o=body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'eurusd-ui'},body:JSON.stringify(body)};
 const r=await fetch(url,o);if(r.status===401){location.href='/login';throw new Error('401')}let j={};try{j=await r.json()}catch(e){}return{ok:r.ok,status:r.status,j}}
const pill=(id,t,c)=>{const e=$(id);e.textContent=t;e.className='badge '+(c||'')};
const f5=x=>Number(x).toFixed(5),usd=x=>(x>=0?'+':'')+Number(x).toFixed(2)+'$';
const LBL={spreadPips:'ספרד מוערך (פיפס)',slipPips:'החלקה מוערכת (פיפס)',riskPct:'סיכון לעסקה (%)',dailyLossPct:'הפסד יומי מקס׳ (%)',minRR:'יחס סיכוי/סיכון מינ׳',minStopPips:'סטופ מינ׳ (פיפס)',maxStopPips:'סטופ מקס׳ (פיפס)',commissionPerLot:'עמלה ללוט ($)',startBalance:'יתרת פתיחה ($)'};
const ST_L={pending:'ממתינה לאישור שלך',approved:'אושרה (סימולציה)',rejected:'נדחתה על ידך',expired:'פגה',wait:'המתנה'};
let M=null,D=null,SIM=null,ST=null,fullOpen=false,setLoaded=false;

/* ---------- market ---------- */
function renderMarket(){
 const st=M?M.status:'server_down',usable=!!(M&&M.usable);
 const L={not_configured:['לא מוגדר','bad'],connecting:['מתחבר…','warn'],connected:['מחובר','ok'],stale:['נתונים ישנים','warn'],error:['שגיאה','bad'],server_down:['אין שרת','bad']}[st]||['?','warn'];
 pill('p-md','נתוני שוק: '+L[0],L[1]);
 if(M&&M.candleTime){const a=Math.max(0,Math.round((Date.now()-Date.parse(M.candleTime))/1000));pill('p-fr','טריות: '+Math.floor(a/60)+' דק׳',usable?'ok':'warn')}else pill('p-fr','טריות: אין נתון','bad');
 const bn=$('banner');if(!usable){bn.style.display='block';bn.innerHTML='אין נתוני שוק שמישים: '+esc(!M?'לא ניתן להגיע לשרת המקומי. ודא ש-npm start רץ.':(M.error||''))+' <a href="/setup">הגדרות</a>. אין ניתוח חדש ולא ניתן לאשר עסקאות עד שהנתונים יחזרו.'}else bn.style.display='none';
 const pe=$('price');if(usable){pe.textContent=f5(M.price);pe.className='price';$('psrc').textContent='מקור: '+M.source+' · נר M5 מ-'+new Date(M.candleTime).toISOString().slice(11,16)+' UTC · רענון שרת כל '+M.pollSeconds+' ש׳ · ספרד: לא זמין מהספק'}else{pe.textContent='אין מחיר שמיש';pe.className='price none';$('psrc').textContent=''}
}
/* ---------- decision + agents ---------- */
function zone(p){const st=(SIM&&SIM.settings)||{spreadPips:0.8,slipPips:0.2},w=(st.spreadPips/2+st.slipPips)*PIP,d=p.side==='BUY'?1:-1,a=Number(p.entry),b=a+d*w;return f5(Math.min(a,b))+' – '+f5(Math.max(a,b))+' (מחיר הכניסה בפועל בסימולציה כולל חצי ספרד והחלקה)'}
function renderDecision(){
 const d=D&&D.decision;if(!d){$('appr').disabled=true;$('rej').disabled=true;$('dec').innerHTML='<span class="mut">אין עדיין החלטה. הניתוח הראשון יופיע כשייסגר נר M5 (נדרשים 60 נרות סגורים).</span>';
  $('agents').innerHTML=['אנליסט שוק','אנליסט פרייס אקשן','אנליסט סקאלפינג','אנליסט חדשות','מנהל סיכונים','סוכן החלטה סופי'].map((n,i)=>`<div class="a"><b>${i+1}. ${esc(n)}</b><span class="badge warn">ממתין לניתוח ראשון</span></div>`).join('');return}
 const p=d.proposal||d.rejectedProposal,li=a=>a&&a.length?'<ul class="l">'+a.slice(0,6).map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>':'<div class="mut">אין</div>';
 $('dec').innerHTML=`<div class="big ${esc(d.action)}">${esc(d.action)}</div><div>${esc(ST_L[d.status]||d.status)} · נר ${esc(d.candleTime.slice(11,16))} UTC</div>
 <div class="kv" style="margin:8px 0"><div><span>ציון ביטחון (היוריסטי)</span>${esc(Math.round(d.confidence*100))}%</div><div><span>ציון משוקלל</span>${esc(d.weightedScore)}</div></div>
 <div class="note">${esc(d.confidenceNote)}</div>
 ${p?`<div class="a" style="margin-top:8px;border-color:${d.proposal?'var(--g)':'var(--r)'}"><b>${d.proposal?'הצעת עסקה':'הצעה שנדחתה'}: ${esc(p.side)}</b><span style="direction:ltr;display:inline-block">Entry ${esc(p.entry)} | SL ${esc(p.sl)} (${esc(p.slPips)}p) | TP ${esc(p.tp)} (${esc(p.tpPips)}p) | R:R ${esc(p.rr)}</span><br><span class="mut" style="direction:ltr;display:inline-block">אזור כניסה: ${esc(zone(p))}</span></div>`:''}
 <div style="margin-top:8px"><b>מנהל סיכונים:</b> ${d.risk?(d.risk.approved?'<span class="pos">אישר</span>':'<span class="neg">וטו</span>'):'<span class="mut">לא נבדקה עסקה</span>'}</div>
 <details><summary>איך מחושב ציון הביטחון</summary><div class="note">${esc(d.confidenceFormula||'')}</div></details>
 <details><summary>ראיות תומכות (${d.supporting.length})</summary>${li(d.supporting)}</details><details><summary>ראיות סותרות ואזהרות (${d.conflicting.length})</summary>${li(d.conflicting)}</details>
 <details ${d.action==='WAIT'?'open':''}><summary>סיבות לדחייה / המתנה (${d.rejectionReasons.length})</summary>${li(d.rejectionReasons)}</details>`;
 const can=d.status==='pending'&&M&&M.usable&&!M.halted;$('appr').disabled=!can;$('rej').disabled=d.status!=='pending';
 $('agents').innerHTML=d.reports.map(r=>{const c={ok:'ok',unavailable:'warn',error:'bad'}[r.status]||'';return `<div class="a"><b>${esc(r.agent)}. ${esc(r.name)}</b><span class="badge ${c}">${esc({ok:'פעיל',unavailable:'לא זמין',error:'שגיאה'}[r.status]||r.status)}</span> <span class="badge">${esc(r.bias)} ${r.agent<5?esc(Number(r.score).toFixed(2)):''}</span>${li((r.warnings||[]).concat(fullOpen?r.evidence:r.evidence.slice(0,2)))}</div>`}).join('');
 $('fullbox').style.display=fullOpen?'block':'none';
 if(fullOpen&&d.risk)$('fullbox').innerHTML='<h2>בדיקות מנהל הסיכונים</h2><ul class="l">'+d.risk.checks.map(c=>`<li class="${c.ok?'pos':'neg'}">${c.ok?'✓':'✗'} ${esc(c.name)}: ${esc(c.detail)}</li>`).join('')+'</ul>';
 else if(fullOpen)$('fullbox').innerHTML='<div class="mut">לא הוצעה עסקה, לכן אין בדיקות סיכון.</div>';
}
/* ---------- simulation ---------- */
function renderSim(){
 if(!SIM)return;const a=SIM.account,s=SIM.stats,o=SIM.open;
 $('acct').innerHTML=[['יתרה',usd(a.balance).replace('+','')],['יתרת פתיחה',a.startBalance+'$'],['הפסד יומי',a.dailyLossPct.toFixed(2)+'%'],['מצב',SIM.halted?'מושהה (חירום)':'פעיל']].map(x=>`<div><span>${esc(x[0])}</span>${esc(x[1])}</div>`).join('');
 if(o){const price=M&&M.usable?M.price:null,B=o.side==='BUY';let live='';if(price!=null){const pp=(B?price-o.entry:o.entry-price)/PIP;live=` · משוער כעת: ${pp.toFixed(1)} פיפס (${usd(pp*o.units*PIP)})`}
  $('open').innerHTML=`<div class="a" style="border-color:var(--g)"><b>עסקה פתוחה #${Number(o.id)} · ${esc(o.side)}</b><span style="direction:ltr;display:inline-block">Entry ${f5(o.entry)} | SL ${f5(o.sl)} | TP ${f5(o.tp)}</span><br><span class="mut">סיכון ${Number(o.risk_usd).toFixed(2)}$${esc(live)}</span><br><button id="cl">סגור עכשיו</button></div>`;
  $('cl').onclick=()=>act('/api/sim/close',{})}else $('open').innerHTML='<div class="mut">אין עסקה פתוחה.</div>';
 const pf=s.profitFactor===null?'—':s.profitFactor.toFixed(2);
 $('stats').innerHTML=[['עסקאות',s.trades],['אחוז הצלחה',s.winRate===null?'—':(s.winRate*100).toFixed(0)+'%'],['פרופיט פקטור',pf],['תוחלת לעסקה',s.expectancy===null?'—':usd(s.expectancy)],['R ממוצע',s.avgR===null?'—':s.avgR.toFixed(2)],['ירידה מקסימלית',s.maxDrawdownPct.toFixed(2)+'%'],['רווח/הפסד כולל',usd(s.net)]].map(x=>`<div><span>${esc(x[0])}</span><strong>${esc(x[1])}</strong></div>`).join('');
 $('hist').innerHTML=SIM.recent.filter(t=>t.status==='closed').slice(0,30).map(t=>`<tr><td>${Number(t.id)}</td><td>${esc(t.side)}</td><td>${f5(t.entry)}</td><td>${f5(t.exit_price)}</td><td>${esc(t.reason)}</td><td>${Number(t.r_mult).toFixed(2)}</td><td class="${t.pnl>0?'pos':'neg'}">${Number(t.pnl).toFixed(2)}</td></tr>`).join('')||'<tr><td colspan="7" class="mut">אין עסקאות סגורות</td></tr>';
 $('pause').classList.toggle('on',!!SIM.halted);$('pause').textContent=SIM.halted?'▶ בטל עצירת חירום':'⏸ עצירת חירום';
 if(!setLoaded){setLoaded=true;renderSettings()}
}
function renderSettings(){const s=SIM.settings;$('setf').innerHTML=Object.keys(LBL).map(k=>`<div><label for="s_${k}">${esc(LBL[k])}</label><input id="s_${k}" type="number" step="any" value="${esc(s[k])}"></div>`).join('')}
/* ---------- notifications / events ---------- */
function renderNotes(n){$('notes').innerHTML=n.slice(0,25).map(x=>`<li><span class="mut">${esc(new Date(x.ts).toLocaleTimeString('he-IL'))}</span> <b>${esc(x.title)}</b>${x.body?'<br><span class="mut">'+esc(x.body)+'</span>':''} <span class="badge ${x.telegram==='sent'?'ok':x.telegram.startsWith('failed')?'bad':''}">${x.telegram==='skipped'?'באפליקציה':'טלגרם: '+esc(x.telegram)}</span></li>`).join('')||'<li class="mut">אין התראות</li>'}
function renderEvents(r){$('evlist').innerHTML=(r.events.length?r.events.map(e=>`<div class="row"><span class="badge ${e.impact==='high'?'bad':''}">${esc(e.impact)}</span> ${esc(new Date(e.ts).toLocaleString('he-IL'))} · ${esc(e.title)} <button data-id="${Number(e.id)}" class="evdel">מחק</button></div>`).join(''):'<div class="mut">אין אירועים. לוח ריק = סוכן החדשות "לא זמין".</div>')+'<div class="note">עדכון אחרון של הלוח: '+(r.lastEntry?esc(new Date(r.lastEntry).toLocaleString('he-IL')):'מעולם לא')+'</div>';
 document.querySelectorAll('.evdel').forEach(b=>b.onclick=async()=>{await api('/api/events/delete',{id:Number(b.dataset.id)});loadEvents()})}
async function loadEvents(){try{const r=await api('/api/events');if(r.ok)renderEvents(r.j)}catch(e){}}
function renderStatus(){if(!ST)return;const t=ST.telegram;pill('p-tg','טלגרם: '+(t.configured?(t.lastError?'שגיאה':'מוגדר'):'לא מוגדר'),t.configured?(t.lastError?'bad':'ok'):'');pill('p-db','מסד נתונים: '+(ST.database.ok?'תקין':'שגיאה'),ST.database.ok?'ok':'bad')}

/* ---------- actions ---------- */
const msg=(t,bad)=>{$('msg').innerHTML='<span class="'+(bad?'neg':'pos')+'">'+esc(t)+'</span>'};
async function act(url,body,okText){try{const r=await api(url,body);msg(r.ok?(okText||'בוצע'):(r.j.error||'נכשל'),!r.ok);await pullAll()}catch(e){if(e.message!=='401')msg('שגיאת תקשורת',true)}}
$('appr').onclick=()=>D&&D.decision&&act('/api/decision/approve',{id:D.decision.id},'העסקה אושרה ונפתחה בסימולציה');
$('rej').onclick=()=>D&&D.decision&&act('/api/decision/reject',{id:D.decision.id},'ההצעה נדחתה');
$('full').onclick=()=>{fullOpen=!fullOpen;renderDecision()};
$('pause').onclick=()=>act('/api/halt',{halted:!(SIM&&SIM.halted)},'מצב העצירה עודכן');
$('reset').onclick=()=>{if(confirm('לאפס יתרה והיסטוריית עסקאות?')){setLoaded=false;act('/api/sim/reset',{confirm:true},'הסימולציה אופסה')}};
$('setsave').onclick=async()=>{const o={};for(const k of Object.keys(LBL))o[k]=Number($('s_'+k).value);const r=await api('/api/settings',o);$('setmsg').textContent=r.ok?'נשמר':(r.j.error||'נכשל');$('setmsg').className='note '+(r.ok?'pos':'neg');if(r.ok){setLoaded=false}pullAll()};
$('evadd').onclick=async()=>{const v=$('evt').value;if(!v){$('evmsg').textContent='בחר תאריך ושעה';return}const r=await api('/api/events',{ts:new Date(v).toISOString(),title:$('evn').value,impact:$('evi').value});$('evmsg').textContent=r.ok?'נוסף':(r.j.error||'נכשל');if(r.ok){$('evn').value=''}loadEvents()};
$('btgo').onclick=async()=>{$('btgo').disabled=true;$('btres').innerHTML='<div class="mut">מושך נתונים ומריץ…</div>';try{const r=await api('/api/backtest',{candles:Number($('btn').value)});renderBt(r.ok?r.j:null,r.ok?'':(r.j.error||'נכשל'))}catch(e){}$('btgo').disabled=false};
function renderBt(r,err){if(!r){$('btres').innerHTML='<div class="neg">'+esc(err)+'</div>';return}const s=r.stats,pf=s.profitFactor===null?'—':s.profitFactor.toFixed(2);
 const cv=r.equityCurve||[],mn=Math.min(...cv,r.settings.startBalance),mx=Math.max(...cv,r.settings.startBalance),pts=cv.map((v,i)=>((i/Math.max(1,cv.length-1))*300).toFixed(1)+','+(88-((v-mn)/((mx-mn)||1))*84).toFixed(1)).join(' ');
 $('btres').innerHTML=`<div class="kv" style="margin-top:8px">${[['תקופה',r.period.from.slice(0,10)+' עד '+r.period.to.slice(0,10)],['נרות',r.period.candles],['עסקאות',s.trades],['הצלחה',s.winRate===null?'—':(s.winRate*100).toFixed(0)+'%'],['פרופיט פקטור',pf],['תוחלת',s.expectancy===null?'—':usd(s.expectancy)],['ירידה מקס׳',s.maxDrawdownPct.toFixed(2)+'%'],['נטו',usd(s.net)]].map(x=>`<div><span>${esc(x[0])}</span>${esc(x[1])}</div>`).join('')}</div>
 <svg class="eq" viewBox="0 0 300 90" preserveAspectRatio="none" role="img" aria-label="עקומת הון"><polyline fill="none" stroke="#3ddc84" stroke-width="1.5" points="${pts}"/></svg>
 <ul class="l mut" style="font-size:12px">${r.caveats.map(c=>'<li>'+esc(c)+'</li>').join('')}</ul>`}

/* ---------- polling ---------- */
async function pullAll(){
 try{const r=await api('/api/market');M=r.j;pill('p-srv','שרת: מחובר','ok')}catch(e){if(e.message==='401')return;M=null;pill('p-srv','שרת: לא זמין','bad')}
 renderMarket();
 try{const [d,s,n]=await Promise.all([api('/api/decision'),api('/api/sim'),api('/api/notifications')]);D=d.j;SIM=s.j;renderDecision();renderSim();renderInd();renderNotes(n.j.notifications||[])}catch(e){}
}
async function pullSlow(){try{const r=await api('/api/status');ST=r.j;renderStatus()}catch(e){}loadEvents()}
setInterval(pullAll,5000);setInterval(pullSlow,20000);setInterval(renderMarket,15000);pullAll();pullSlow();
api('/api/backtest').then(r=>{if(r.ok&&r.j.backtests&&r.j.backtests[0])renderBt(r.j.backtests[0].result,'')}).catch(()=>{});

/* ---------- TradingView embed (display only) ---------- */
function tvState(ok,m){pill('p-tv','TradingView: '+(ok?'נטען':'שגיאה'),ok?'ok':'bad');if(ok)$('tvmsg').style.display='none';else{$('tvmsg').style.display='grid';$('tvmsg').innerHTML='הגרף לא נטען: '+esc(m)+'<br><a href="/setup">בדיקת חיבור</a>'}}
(function(){const s=document.createElement('script');s.src='https://s3.tradingview.com/tv.js';
 s.onload=()=>{try{new TradingView.widget({autosize:true,symbol:'FX:EURUSD',interval:'5',timezone:'Etc/UTC',theme:'dark',style:'1',locale:'he',toolbar_bg:'#151917',enable_publishing:false,allow_symbol_change:false,container_id:'tv'});let n=0;const iv=setInterval(()=>{if($('tv').querySelector('iframe')){clearInterval(iv);tvState(true)}else if(++n>30){clearInterval(iv);tvState(false,'לא נוצר אלמנט גרף תוך 15 שניות')}},500)}catch(e){tvState(false,e.message)}};
 s.onerror=()=>tvState(false,'הסקריפט נחסם או שאין חיבור לאינטרנט');document.head.appendChild(s)})();
$('logout').onclick=async e=>{e.preventDefault();try{await api('/api/logout',{})}catch(x){}location.href='/login'};

/* ---------- timeframes, indicators, sentiment, health ---------- */
const TFS=['M1','M5','M15','M30','H1','H4','D1'],TVI={M1:'1',M5:'5',M15:'15',M30:'30',H1:'60',H4:'240',D1:'D'};
let curTf='M5',tfData=null,tfErr='',tfBusy=false;
function drawTfBar(){$('tfbar').innerHTML=TFS.map(t=>`<button class="tfb${t===curTf?' on':''}" data-tf="${t}" aria-pressed="${t===curTf}">${t}</button>`).join('')+'<button id="tfref" title="משיכה מחדש (קריאת API)">↻</button>';
 document.querySelectorAll('.tfb').forEach(b=>b.onclick=()=>{curTf=b.dataset.tf;tfData=null;tfErr='';drawTfBar();renderInd();loadTf(false);mountTv()});$('tfref').onclick=()=>loadTf(true)}
async function loadTf(force){if(curTf==='M5'&&!force)return;tfBusy=true;renderInd();try{const r=await api('/api/candles?tf='+curTf+'&n=250');if(r.ok){tfData=r.j;tfErr=''}else{tfData=null;tfErr=r.j.error||'נכשל'}}catch(e){tfErr='שגיאת תקשורת'}tfBusy=false;renderInd()}
function renderInd(){
 let i=null,src='',note='';
 if(curTf==='M5'&&!tfData){const d=D&&D.decision;i=d&&d.indicators;src=d?'נר M5 סגור '+d.candleTime.slice(11,16)+' UTC (מתוך הניתוח האחרון)':''}
 else if(tfData){i=tfData.indicators;src=tfData.tf+' · '+tfData.candles.length+' נרות סגורים · נמשך '+new Date(tfData.fetchedAt).toLocaleTimeString('he-IL')+(tfData.cached?' (מהמטמון)':'')}
 if(tfBusy){$('ind').innerHTML='<div class="mut">טוען…</div>';return}
 if(tfErr){$('ind').innerHTML='<div class="neg">'+esc(tfErr)+'</div>';$('indnote').textContent='';return}
 if(!i){$('ind').innerHTML='<div class="mut">אין נתונים לטווח זה עדיין.</div>';$('indnote').textContent='';return}
 const L={BULLISH:'שורי',BEARISH:'דובי',NEUTRAL:'ניטרלי'},V={high:'גבוהה',normal:'רגילה',low:'נמוכה'},T={up:'עולה',down:'יורדת',flat:'מישורית'};
 const rows=[['סנטימנט',L[i.sentimentLabel]+' ('+i.sentiment.toFixed(2)+')'],['מגמה (EMA20/50)',T[i.trend]],['RSI(14)',i.rsi.toFixed(1)],['MACD',(i.macd/PIP).toFixed(2)+'p'],['MACD סיגנל',(i.macdSignal/PIP).toFixed(2)+'p'],['היסטוגרמה',(i.macdHist/PIP).toFixed(2)+'p'],['EMA20',f5(i.ema20)],['EMA50',f5(i.ema50)],['EMA200'+(i.ema200Reliable?'':' (חלקי)'),f5(i.ema200)],['ATR(14)',i.atrPips.toFixed(1)+' פיפס'],['תנודתיות',V[i.volatility]+' ('+i.volRatio.toFixed(2)+'×)'],['התנגדות קרובה',i.resistance?f5(i.resistance):'—'],['תמיכה קרובה',i.support?f5(i.support):'—']];
 $('ind').innerHTML=rows.map(r=>`<div><span>${esc(r[0])}</span>${esc(r[1])}</div>`).join('');
 $('indnote').textContent=src+'. סנטימנט = ממוצע 4 הצבעות: EMA20 מול EMA50, RSI מעל 55/מתחת 45, היסטוגרמת MACD, מחיר מול EMA200. מחושב מהנרות, לא סנטימנט שוק/חדשות.'}
async function pullHealth(){try{const r=await api('/api/health');if(!r.ok)return;const h=r.j,li=(ok,t)=>`<li class="${ok?'pos':'neg'}">${ok?'●':'○'} ${esc(t)}</li>`,m=h.marketData;
 $('health').innerHTML=[li(true,'שרת פעיל '+Math.floor(h.server.uptimeSec/60)+' דק׳'),li(m.status==='connected','נתוני שוק: '+m.status+(m.failures?' (כשלונות: '+m.failures+')':'')+(m.latencyMs!=null?' · '+m.latencyMs+'ms':'')),li(h.database.ok,'מסד נתונים'),li(!!h.analysis.lastDecisionAt,'ניתוח אחרון: '+(h.analysis.lastDecisionAt?new Date(h.analysis.lastDecisionAt).toLocaleTimeString('he-IL'):'עדיין לא')),`<li class="mut">טלגרם: ${h.telegram.configured?(h.telegram.lastError?'שגיאה':'מוגדר'):'לא מוגדר'} · Webhook: ${h.webhook?'פעיל':'כבוי'}</li>`,li(!h.halted,'סימולציה: '+(h.halted?'מושהית (חירום)':'פעילה'))].join('')}catch(e){}}
function mountTv(){const box=$('tv');box.innerHTML='';if(typeof TradingView==='undefined')return;try{new TradingView.widget({autosize:true,symbol:'FX:EURUSD',interval:TVI[curTf],timezone:'Etc/UTC',theme:'dark',style:'1',locale:'he',toolbar_bg:'#151917',enable_publishing:false,allow_symbol_change:false,container_id:'tv'})}catch(e){tvState(false,e.message)}}
drawTfBar();pullHealth();setInterval(pullHealth,15000);setInterval(()=>{if(curTf==='M5'&&!tfData)renderInd()},5000);
