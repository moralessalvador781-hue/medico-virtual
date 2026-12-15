const base=process.env.BASE||'http://localhost:3107';let ok=0,fail=0;const t=(n,c)=>{c?ok++:fail++;console.log(c?'OK':'FAIL',n)};
let cookie='';
async function req(u,m='GET',b){const r=await fetch(base+u,{method:m,headers:{'Content-Type':'application/json',cookie},body:b?JSON.stringify(b):undefined});const sc=r.headers.get('set-cookie');if(sc)cookie=sc.split(';')[0];return{r,d:await r.json().catch(()=>({}))}}
let {d}=await req('/health');t('health specialties>=40',d.ok&&d.specialties>=40);
({d}=await req('/api/content'));t('content',d.specialties.length>=40&&d.symptoms.length>=35&&d.meds.length>=18&&d.guides.length>=8&&d.redFlags.length>=8);
t('cardiologia exists',d.specialties.some(s=>s.id==='cardiologia'));t('pediatria exists',d.specialties.some(s=>s.id==='pediatria'));
({d}=await req('/api/register','POST',{username:'salvador',name:'Salvador',password:'12345678',consent:true,adult:true,founderCode:process.env.FOUNDER_CLAIM_CODE}));t('founder salvador',d.user?.founder===true);t('recovery code',!!d.recoveryCode);
({d}=await req('/api/me'));t('session persists',d.user?.username==='salvador');
({d}=await req('/api/ask','POST',{text:'Tengo dolor de pecho y me falta el aire'}));t('danger 911',d.danger&&d.answer.includes('911'));t('disclaimer',d.answer.includes('no es un diagnóstico'));
({d}=await req('/api/ask','POST',{text:'Mi hijo tiene fiebre',specialty:'pediatria'}));t('pediatria answer',d.specialty.id==='pediatria');
({d}=await req('/api/ask','POST',{text:'¿Para qué es el paracetamol?'}));t('med answer',d.answer.includes('Paracetamol'));
await req('/api/profile','POST',{age:'33',allergies:'ninguna',conditions:'',notes:''});
({d}=await req('/api/my-meds','POST',{name:'Paracetamol',dose:'como receta',when_text:'8am'}));t('add med',!!d.id);
({d}=await req('/api/log','POST',{symptom:'fiebre',level:5,note:'ayer'}));t('log',!!d.id);
({d}=await req('/api/my'));t('my data',d.meds.length===1&&d.logs.length===1&&d.chats.length>=3);
({d}=await req('/api/founder/stats'));t('founder stats',+d.users>=1);

// Pagos: usuario normal bloqueado, checkout semana/quincena, fundador confirma, vence/reactiva
let cookie2='';
async function req2(u,m='GET',b){const r=await fetch(base+u,{method:m,headers:{'Content-Type':'application/json',cookie:cookie2},body:b?JSON.stringify(b):undefined});const sc=r.headers.get('set-cookie');if(sc)cookie2=sc.split(';')[0];return{r,d:await r.json().catch(()=>({}))}}
({d}=await req2('/api/register','POST',{username:'paciente1',name:'Paciente',password:'12345678',email:'paciente1@example.com',consent:true,adult:true}));
t('paciente sin acceso',d.user?.active===false);t('planes 27, 60 y 100',d.payment.plans.some(p=>p.price===27&&p.days===7)&&d.payment.plans.some(p=>p.price===60&&p.days===15)&&d.payment.plans.some(p=>p.price===100&&p.days===30&&p.cardPrice===108));
let rr=await req2('/api/ask','POST',{text:'Tengo tos'});t('ask bloqueado 402',rr.r.status===402);
rr=await req2('/api/ask','POST',{text:'Tengo dolor de pecho y me falta el aire'});t('urgencia 911 aun sin pago',rr.r.status===200&&rr.d.danger);
({d}=await req2('/api/checkout','POST',{plan:'semana',method:'spei'}));t('checkout semana 27 concepto doctor',d.amount===27&&d.concepto==='doctor'&&!!d.code);
const folioSemana=d.folio;
({d}=await req('/api/founder/payments'));const paySemana=d.payments.find(p=>p.folio===folioSemana);t('fundador ve pago',!!paySemana);
await req('/api/founder/decide-payment','POST',{paymentId:paySemana.id,approve:true});
({d}=await req2('/api/payments/'+folioSemana+'/status'));t('semana activa al pagar',d.status==='confirmed'&&d.user.active===true);
rr=await req2('/api/ask','POST',{text:'Tengo tos'});t('ask activo tras pago',rr.r.status===200);
({d}=await req2('/api/checkout','POST',{plan:'quincena',method:'spei'}));t('checkout quincena 60',d.amount===60&&d.days===15);
({d}=await req2('/api/checkout','POST',{plan:'mes',method:'spei'}));t('checkout mes 100 concepto doctor',d.amount===100&&d.days===30&&d.concepto==='doctor');
// Legal, cuenta, soporte, recuperación
for(const u of ['/privacidad','/terminos','/consentimiento']){const r=await fetch(base+u);t('legal '+u,r.status===200)}
rr=await req2('/api/register','POST',{username:'sinconsent',password:'12345678'});t('sin consentimiento bloqueado',rr.r.status===400);
({d}=await req2('/api/account/export'));t('export datos',!!d.user&&Array.isArray(d.chats));
({d}=await req2('/api/support','POST',{topic:'pago',email:'paciente1@example.com',message:'Mi pago no se activo'}));t('soporte folio',!!d.folio);
({d}=await req('/api/founder/support'));t('fundador ve soporte',d.tickets.length>=1);
let c3='';const r3=await fetch(base+'/api/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'recupera1',password:'12345678',consent:true,adult:true})});const d3=await r3.json();
const r4=await fetch(base+'/api/reset',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'recupera1',code:d3.recoveryCode,password:'87654321'})});t('recuperar con codigo',r4.status===200);
const cookieDel=r4.headers.get('set-cookie').split(';')[0];
const r5=await fetch(base+'/api/account',{method:'DELETE',headers:{'Content-Type':'application/json',cookie:cookieDel},body:JSON.stringify({password:'87654321'})});t('borrar cuenta',r5.status===200);
console.log(`\n${ok} ok, ${fail} fail`);process.exit(fail?1:0);
