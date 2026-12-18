const $=id=>document.getElementById(id);
async function go(){$('e').textContent='';
 try{const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'eurusd-ui'},body:JSON.stringify({password:$('pw').value})});
  const j=await r.json().catch(()=>({}));if(r.ok)location.href='/';else $('e').textContent=j.error||'ההתחברות נכשלה'}
 catch(e){$('e').textContent='השרת לא זמין'}}
$('go').onclick=go;$('pw').addEventListener('keydown',e=>{if(e.key==='Enter')go()});
