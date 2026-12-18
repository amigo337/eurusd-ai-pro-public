const $=id=>document.getElementById(id);
const H={'Content-Type':'application/json','X-Requested-With':'eurusd-ui'};
function show(s){const b=$('st');
 if(!s.admin.enabled){b.textContent='כניסת מנהל לא הוגדרה בשרת (ADMIN_TOKEN)';b.className='badge warn';$('in').disabled=true;$('tok').disabled=true;return}
 b.textContent=s.admin.signedIn?'מחובר כמנהל':'לא מחובר';b.className='badge '+(s.admin.signedIn?'ok':'');
 $('out').hidden=!s.admin.signedIn;$('in').hidden=s.admin.signedIn;$('tok').hidden=s.admin.signedIn}
async function load(){try{const r=await fetch('/api/status',{cache:'no-store'});show(await r.json())}catch(e){$('st').textContent='שרת לא זמין';$('st').className='badge bad'}}
$('f').onsubmit=async e=>{e.preventDefault();$('res').textContent='';
 try{const r=await fetch('/api/admin/login',{method:'POST',headers:H,body:JSON.stringify({token:$('tok').value})});const j=await r.json().catch(()=>({}));
  $('tok').value='';$('res').textContent=r.ok?'נכנסת בהצלחה':(j.error||'נכשל')}catch(x){$('res').textContent='שגיאת תקשורת'}
 load()};
$('out').onclick=async()=>{try{await fetch('/api/admin/logout',{method:'POST',headers:H,body:'{}'})}catch(e){}$('res').textContent='יצאת';load()};
load();
