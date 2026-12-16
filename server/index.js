import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SYMPTOMS, MEDS, RED_FLAGS, GUIDES, CONTENT_REVIEW } from './content.js';
import { PRIVACIDAD, TERMINOS, CONSENTIMIENTO, LEGAL_VERSION } from './legal.js';
import { pollSpeiNotices } from './gmail.js';
import { ICONS } from './icons.js';
import { FARMACIA } from './farmacia.js';
import { FAR_IMG } from './farmacia-images.js';
import { FAR_DATA } from './farmacia-img-data.js';
// Doctor Claro: $27 semana, $60 cada 15 días o $100 al mes (orden Salvador
// 2026-12-14, supersede gratis). Tarjeta con comisión incluida para que a
// Salvador le quede neto: $32 / $66 / $108. Concepto SPEI «doctor».
// 2026-12-15: 1 día gratis de acceso libre al registrarse (sin tarjeta);
// al vencer, precios $27/$60/$100. Si paga durante la prueba, el plan se
// suma desde el fin de la prueba (confirmPayment extiende member_until).
const TRIAL_DAYS=1;
const PLANS={semana:{id:'semana',label:'1 semana',days:7,price:27,cardPrice:32},quincena:{id:'quincena',label:'15 días',days:15,price:60,cardPrice:66},mes:{id:'mes',label:'1 mes',days:30,price:100,cardPrice:108}};
const CONCEPTO='doctor';
const __dirname=path.dirname(fileURLToPath(import.meta.url));
const SPECIALTIES=JSON.parse(fs.readFileSync(path.join(__dirname,'specialties.json'),'utf8'));
const app=express(); app.disable('x-powered-by'); app.set('trust proxy',1);
app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(self),microphone=(self),geolocation=()','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"}); if(process.env.NODE_ENV==='production')res.set('Strict-Transport-Security','max-age=31536000; includeSubDomains'); next()});
const hits=new Map(); const rate=(max,mins)=>(req,res,next)=>{const k=req.ip+req.path,now=Date.now(),a=(hits.get(k)||[]).filter(t=>now-t<mins*60000); if(a.length>=max)return res.status(429).json({error:'Demasiados intentos. Espera unos minutos.'}); a.push(now);hits.set(k,a);next()};
app.use('/api/webhooks/stripe',express.raw({type:'application/json'})); app.use('/api/prescriptions',express.json({limit:'2mb'})); app.use(express.json({limit:'256kb'}));
for(const [name,b64] of Object.entries(ICONS))app.get('/'+name,(req,res)=>{res.type('png').set('Cache-Control','public,max-age=31536000,immutable').send(Buffer.from(b64,'base64'))});
app.get('/farmacia-img/:f',(req,res)=>{const b=FAR_DATA[req.params.f];if(!b)return res.sendStatus(404);res.set({'Content-Type':'image/webp','Cache-Control':'public,max-age=604800'}).send(Buffer.from(b,'base64'))});
app.use(express.static(path.join(__dirname,'..','public')));
let pool;
async function initDb(){
  if(process.env.PG_MEM==='1'||!process.env.DATABASE_URL){
    const {newDb}=await import('pg-mem'); const db=newDb(); const pg=db.adapters.createPg(); pool=new pg.Pool();
  } else {
    const pg=(await import('pg')).default;
    pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},max:5});
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY,username TEXT UNIQUE NOT NULL,name TEXT,pass TEXT NOT NULL,founder BOOLEAN DEFAULT FALSE,created_at TIMESTAMPTZ DEFAULT now());
  ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS member_until TIMESTAMPTZ;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_until TIMESTAMPTZ;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS consent_version TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_hash TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_hash TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_until TIMESTAMPTZ;
  CREATE TABLE IF NOT EXISTS support_tickets(id SERIAL PRIMARY KEY,user_id INT,email TEXT,topic TEXT,message TEXT,status TEXT DEFAULT 'open',created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS payments(id SERIAL PRIMARY KEY,folio TEXT UNIQUE NOT NULL,user_id INT NOT NULL,email TEXT,plan TEXT NOT NULL,amount INT NOT NULL,method TEXT NOT NULL,status TEXT DEFAULT 'pending',created_at TIMESTAMPTZ DEFAULT now(),confirmed_at TIMESTAMPTZ);
  CREATE TABLE IF NOT EXISTS bank_notices(id SERIAL PRIMARY KEY,message_id TEXT UNIQUE NOT NULL,amount INT,concept TEXT,sender_name TEXT,bank_reference TEXT,tracking_key TEXT,movement_id TEXT,processed BOOLEAN DEFAULT FALSE,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INT NOT NULL,created_at TIMESTAMPTZ DEFAULT now());
  ALTER TABLE sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
  CREATE TABLE IF NOT EXISTS profiles(user_id INT PRIMARY KEY,age TEXT,allergies TEXT,conditions TEXT,notes TEXT);
  CREATE TABLE IF NOT EXISTS my_meds(id SERIAL PRIMARY KEY,user_id INT NOT NULL,name TEXT,dose TEXT,when_text TEXT,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS symptom_log(id SERIAL PRIMARY KEY,user_id INT NOT NULL,symptom TEXT,level INT,note TEXT,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS guest_asks(id SERIAL PRIMARY KEY,guest_hash TEXT,ip_hash TEXT,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS chats(id SERIAL PRIMARY KEY,user_id INT,specialty TEXT,question TEXT,answer TEXT,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS prescriptions(id SERIAL PRIMARY KEY,user_id INT NOT NULL,photo TEXT NOT NULL,reading TEXT,detected TEXT,note TEXT,status TEXT DEFAULT 'guardada',created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS pharmacy_orders(id SERIAL PRIMARY KEY,folio TEXT UNIQUE NOT NULL,user_id INT NOT NULL,items TEXT NOT NULL,total NUMERIC NOT NULL,delivery TEXT,address TEXT,phone TEXT,prescription_id INT,status TEXT DEFAULT 'pendiente',created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS doctor_profiles(id SERIAL PRIMARY KEY,user_id INT,name TEXT NOT NULL,specialty TEXT NOT NULL,cedula TEXT,bio TEXT,price INT DEFAULT 0,city TEXT,state TEXT,modes TEXT DEFAULT 'video,presencial,chat',services TEXT,languages TEXT DEFAULT 'Español',experience INT DEFAULT 0,insurances TEXT,verified BOOLEAN DEFAULT FALSE,active BOOLEAN DEFAULT TRUE,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS appointments(id SERIAL PRIMARY KEY,folio TEXT UNIQUE NOT NULL,user_id INT NOT NULL,doctor_id INT NOT NULL,mode TEXT NOT NULL,date TEXT NOT NULL,time TEXT NOT NULL,reason TEXT,status TEXT DEFAULT 'pendiente',video_room TEXT,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS reviews(id SERIAL PRIMARY KEY,user_id INT NOT NULL,doctor_id INT NOT NULL,appointment_id INT UNIQUE,rating INT NOT NULL,comment TEXT,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS reminders(id SERIAL PRIMARY KEY,user_id INT NOT NULL,title TEXT NOT NULL,kind TEXT DEFAULT 'cita',when_at TEXT NOT NULL,repeat_text TEXT,note TEXT,done BOOLEAN DEFAULT FALSE,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS appointment_messages(id SERIAL PRIMARY KEY,appointment_id INT NOT NULL,user_id INT NOT NULL,body TEXT NOT NULL,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS e_prescriptions(id SERIAL PRIMARY KEY,appointment_id INT NOT NULL,user_id INT NOT NULL,doctor_id INT NOT NULL,body TEXT NOT NULL,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS doctor_questions(id SERIAL PRIMARY KEY,user_id INT NOT NULL,specialty TEXT,question TEXT NOT NULL,answer TEXT,status TEXT DEFAULT 'pendiente',created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS favorites(id SERIAL PRIMARY KEY,user_id INT NOT NULL,doctor_id INT NOT NULL,UNIQUE(user_id,doctor_id));`);
}
const q=(s,p)=>pool.query(s,p);
const hash=p=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(p,salt,32).toString('hex')};
const verify=(p,h)=>{try{const[salt,x]=String(h).split(':');const y=crypto.scryptSync(String(p||''),salt,32);return x&&Buffer.from(x,'hex').length===y.length&&crypto.timingSafeEqual(Buffer.from(x,'hex'),y)}catch{return false}};
const sha=v=>crypto.createHash('sha256').update(String(v)).digest('hex');
function cookies(req){const o={};(req.headers.cookie||'').split(';').forEach(c=>{const[k,...v]=c.trim().split('=');if(k)o[k]=decodeURIComponent(v.join('='))});return o}
async function auth(req,res,next){try{const t=cookies(req).med_session;if(!t)return res.status(401).json({error:'Entra primero'});const r=await q('SELECT u.id,u.username,u.name,u.founder,u.email,u.member_until,u.trial_until FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND (s.expires_at IS NULL OR s.expires_at>now())',[t]);if(!r.rows[0])return res.status(401).json({error:'Sesión vencida'});req.user=r.rows[0];next()}catch(e){res.status(500).json({error:e.message})}}
async function makeSession(res,uid){const t=crypto.randomBytes(32).toString('hex');await q("INSERT INTO sessions(token,user_id,expires_at) VALUES($1,$2,now()+interval '90 days')",[t,uid]);res.setHeader('Set-Cookie',`med_session=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${90*24*3600}${process.env.NODE_ENV==='production'?'; Secure':''}`)}

const isActive=u=>Boolean(u&&(u.founder||(u.member_until&&new Date(u.member_until).getTime()>Date.now())));
const inTrial=u=>Boolean(u&&!u.founder&&u.trial_until&&new Date(u.trial_until).getTime()>Date.now()&&(!u.member_until||new Date(u.member_until).getTime()<=new Date(u.trial_until).getTime()+1000));
const publicUser=u=>u?{id:u.id,username:u.username,name:u.name,founder:!!u.founder,email:u.email||null,memberUntil:u.member_until||null,trialUntil:u.trial_until||null,trial:inTrial(u),trialDays:TRIAL_DAYS,active:isActive(u)}:null;
function paymentInfo(){return{trialDays:TRIAL_DAYS,plans:Object.values(PLANS),concepto:CONCEPTO,clabe:process.env.PAYMENT_CLABE||process.env.CLABE_CUENTA||null,titular:process.env.CLABE_TITULAR||null,stripeSemana:process.env.STRIPE_LINK_SEMANA||null,stripeQuincena:process.env.STRIPE_LINK_QUINCENA||process.env.STRIPE_LINK_MEMBRESIA||null,stripeMes:process.env.STRIPE_LINK_MES||null}}
async function requireActive(req,res,next){await auth(req,res,()=>{if(isActive(req.user))return next();res.status(402).json({error:'Tu día gratis terminó. Elige $27 por semana, $60 cada 15 días o $100 al mes para seguir.',payment:paymentInfo(),user:publicUser(req.user)})})}
async function confirmPayment(payment,method){
  const plan=PLANS[payment.plan]; if(!plan)return false;
  const u=(await q('SELECT * FROM users WHERE id=$1',[payment.user_id])).rows[0]; if(!u)return false;
  const base=u.member_until&&new Date(u.member_until).getTime()>Date.now()?new Date(u.member_until).getTime():Date.now();
  const until=new Date(base+plan.days*86400000);
  await q('UPDATE users SET member_until=$1 WHERE id=$2',[until.toISOString(),u.id]);
  await q("UPDATE payments SET status='confirmed',method=$1,confirmed_at=now() WHERE id=$2",[method,payment.id]);
  console.log('[pagos] Doctor Claro confirmado',payment.folio,payment.plan,payment.amount,method);
  return until;
}
const noticeStore={
  async getBankNotice(id){const r=await q('SELECT * FROM bank_notices WHERE message_id=$1',[id]);return r.rows[0]||null},
  async saveBankNotice(n){await q('INSERT INTO bank_notices(message_id,amount,concept,sender_name,bank_reference,tracking_key,movement_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(message_id) DO NOTHING',[n.messageId,Math.round(n.amountMxn),n.concept,n.senderName,n.bankReference,n.trackingKey,n.movementId])}
};
async function sweepSpei(){
  try{
    await pollSpeiNotices(noticeStore);
    const notices=(await q("SELECT * FROM bank_notices WHERE processed=FALSE ORDER BY id")).rows;
    let activated=0;
    for(const n of notices){
      const plan=Object.values(PLANS).find(x=>x.price===Number(n.amount));
      if(!plan)continue;
      const cand=(await q("SELECT * FROM payments WHERE status='pending' AND method='spei' AND amount=$1 AND created_at>now()-interval '7 days' ORDER BY id",[plan.price])).rows;
      if(cand.length!==1)continue; // 0 o varios: decide fundador, no adivinar
      if(await confirmPayment(cand[0],'spei')){activated++;await q('UPDATE bank_notices SET processed=TRUE WHERE id=$1',[n.id])}
    }
    return activated;
  }catch(e){console.error('[spei]',e.message);return 0}
}
const norm=s=>(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
function routeSpecialty(text,chosen){
  if(chosen && SPECIALTIES.find(s=>s.id===chosen)) return SPECIALTIES.find(s=>s.id===chosen);
  const t=norm(text); let best=SPECIALTIES[0],score=0;
  for(const s of SPECIALTIES){let sc=0;for(const k of norm(s.keys+' '+s.name).split(/\s+/)) if(k.length>3&&t.includes(k))sc++; if(sc>score){score=sc;best=s}}
  return best;
}
function affirmed(t,phrases){return phrases.some(ph=>{const x=norm(ph);let i=t.indexOf(x);while(i>=0){const before=t.slice(Math.max(0,i-24),i);if(!/(^|\s)(no|sin|niega|nunca|tampoco|ni)\s+(\w+\s+){0,2}$/.test(before))return true;i=t.indexOf(x,i+x.length)}return false})}
function scoreItem(t,item){let sc=0;const name=norm(item.name);if(t.includes(name))sc+=8;for(const k of norm(item.keys||'').split(/\s+/)){if(k.length>3&&new RegExp('(^|[^a-z0-9])'+k+'([^a-z0-9]|$)').test(t))sc+=k.length>6?3:2}return sc}
function ranked(t,items){return items.map(x=>({x,sc:scoreItem(t,x)})).filter(y=>y.sc>0).sort((a,b)=>b.sc-a.sc)}
// Varios síntomas a la vez (orden Salvador 2026-12-15): los elegidos con los
// botones llegan por id (exactos) y del texto libre se detectan TODOS los que
// coincidan, sin contar los negados («no tengo fiebre») ni genéricos sueltos.
const GENERIC_KEYS=new Set(['dolor','sangre','alta','alto','ojos','oido','orina','pecho','sin','con','quiero','ganas','para']);
function affirmedWord(t,phrases){return phrases.some(ph=>{const x=norm(ph).replace(/[/()]/g,' ').replace(/\s+/g,' ').trim();const re=new RegExp('(^|[^a-z0-9])'+x.replace(/ /g,'\\s+')+'([a-z0-9]*)','g');let m;while((m=re.exec(t))){if(m[2]&&!x.includes(' ')&&x.length<6)continue;const before=t.slice(Math.max(0,m.index-24),m.index+m[1].length);if(!/(^|\s)(no|sin|niega|nunca|tampoco|ni)\s+(\w+\s+){0,2}$/.test(before))return true}return false})}
const CONTEXT_REQUIRED={'dolor-garganta-nino':['nino','nina','bebe','hijo','hija'],'embarazo':['embaraz'],'alergia':['alergia','estornudos','ojos llorosos'],'dolor-pecho-nino':['rinon','piedra','colico'],'vision':['vista','vision','no veo','borrosa'],'oido-zumbido':['zumbido','tinnitus'],'ojo-rojo':['ojo rojo','conjuntivitis'],'piel-ronchas':['ronchas','comezon','sarpullido']};
function detectSymptoms(t,selectedIds){
  const picked=new Map();
  for(const id of (Array.isArray(selectedIds)?selectedIds:[]).slice(0,10)){
    const s=SYMPTOMS.find(x=>x.id===String(id)); if(s)picked.set(s.id,{sym:s,sc:100});
  }
  for(const s of SYMPTOMS){
    if(picked.has(s.id))continue;
    const req=CONTEXT_REQUIRED[s.id];
    if(req&&!affirmedWord(t,req))continue;
    let sc=0;
    if(affirmedWord(t,[s.name]))sc+=8;
    for(const k of norm(s.keys||'').split(/\s+/)){
      if((k.length<4&&k!=='tos')||GENERIC_KEYS.has(k))continue;
      if(affirmedWord(t,[k]))sc+=k.length>6?3:2;
    }
    if(sc>=2)picked.set(s.id,{sym:s,sc});
  }
  return [...picked.values()].sort((a,b)=>b.sc-a.sc).slice(0,6).map(x=>x.sym);
}
function answerDoctor(text,chosen,ctx={}){
  const t=norm(text);
  const medR=ranked(t,MEDS);
  const syms=detectSymptoms(t,ctx.symptoms);
  const sym=syms[0]||null, sym2=syms[1]||null, med=medR[0]?.x||null;
  const spec=(chosen&&SPECIALTIES.find(s=>s.id===chosen))||(sym&&SPECIALTIES.find(s=>s.id===sym.spec))||routeSpecialty(text,chosen);
  const tempM=t.match(/(3[5-9]|4[0-2])([.,]\d)?\s*(°|grados|c\b)?/);const temp=tempM?parseFloat((tempM[1]+(tempM[2]||'')).replace(',','.')):null;
  const intM=t.match(/(\d{1,2})\s*(de|\/)\s*10/);const intensity=intM?Math.min(10,+intM[1]):(/muy fuerte|insoportable/.test(t)?9:/fuerte/.test(t)?7:/leve|poco/.test(t)?3:null);
  const ageM=t.match(/tengo\s+(\d{1,3})\s+anos/);const age=ageM?+ageM[1]:(ctx.age?parseInt(ctx.age)||null:null);
  const child=affirmed(t,['mi bebe','mi hijo','mi hija','nino','nina','bebe de']);
  const babyMonths=(t.match(/(\d{1,2})\s*meses/)||[])[1];const pregnant=affirmed(t,['embarazada','embarazo']);
  const duration=(t.match(/desde (hoy|ayer|anoche|hace \d+ (hora|horas|dia|dias|semana|semanas|mes|meses))/)||[])[0]||(affirmed(t,['hoy'])?'hoy':affirmed(t,['ayer'])?'ayer':null);
  const has=(...ph)=>affirmed(t,ph);
  const red=[];
  if(has('quiero morir','hacerme dano','suicid','quitarme la vida'))red.push('ideas de hacerte daño');
  if(has('dolor de pecho','opresion en el pecho','aprieta el pecho'))red.push('dolor u opresión en el pecho');
  if(has('no puedo respirar','me falta el aire','falta de aire fuerte','labios morados','no puedo hablar completo'))red.push('falta de aire importante');
  if(has('debilidad de un lado','habla rara','boca torcida','no puedo mover un brazo','vision de golpe'))red.push('posible señal de embolia (cara/brazo/habla)');
  if(has('convulsion','desmay','no despierta','confusion fuerte'))red.push('convulsión, desmayo o confusión');
  if(has('vomito con sangre','sangrado fuerte','no para la sangre','popo negra con mareo'))red.push('sangrado importante');
  if(has('hinchazon de labios','hinchazon de lengua','se me hincha la garganta')&&has('falta el aire','silbido','no puedo respirar','mareo'))red.push('posible alergia grave');
  if(temp!==null&&temp>=39.5)red.push(`temperatura de ${temp}°C`);
  if(child&&babyMonths!==undefined&&+babyMonths<3&&has('fiebre'))red.push('bebé menor de 3 meses con fiebre');
  if(pregnant&&has('sangrado','dolor fuerte','vista borrosa','se mueve menos','menos movimientos'))red.push('señal de alarma en embarazo');
  if(has('abdomen duro','panza dura')&&has('dolor'))red.push('abdomen duro con dolor');
  const isDanger=red.length>0;
  const yellow=[];
  if(temp!==null&&temp>=38.5&&temp<39.5)yellow.push(`temperatura de ${temp}°C`);
  if(intensity!==null&&intensity>=8)yellow.push(`intensidad ${intensity}/10`);
  if(has('sangre en orina','sangre en popo','sangre en heces'))yellow.push('sangre en orina o popó');
  if(has('no orina','no puedo orinar','mucha sed y mareo','no retiene liquidos'))yellow.push('posible deshidratación o problema para orinar');
  if(has('vomito','diarrea')&&has('mareo','mucha sed','no orina','fiebre'))yellow.push('vómito/diarrea con señal de deshidratación o fiebre');
  if(/hace [3-9] dias|hace \d+ semanas/.test(t)&&sym)yellow.push('lleva varios días');
  const symIds=syms.map(s=>s.id);
  if(symIds.includes('vomito')&&symIds.includes('diarrea'))yellow.push('vómito y diarrea juntos: cuidado con deshidratarte');
  if(syms.length>=3&&has('fiebre'))yellow.push(`${syms.length} síntomas juntos con fiebre`);
  const missing=[];
  if(!duration)missing.push('desde cuándo');
  if(intensity===null&&sym)missing.push('qué tan fuerte del 1 al 10');
  if(has('fiebre')&&temp===null)missing.push('temperatura exacta');
  if(!age&&!child)missing.push('edad');
  if(med||has('que puedo tomar','que tomo')){missing.push('alergias');if(!pregnant)missing.push('si hay embarazo');missing.push('enfermedades como riñón, hígado, gastritis, diabetes o presión alta')}
  const uniqMissing=[...new Set(missing)].slice(0,4);
  const precision=isDanger?'alta para urgencia':sym&&uniqMissing.length<=1?'alta':sym||med?'media':'baja';
  let parts=[];
  parts.push(`🩺 Asistente de ${spec.name} ${spec.icon}. Precisión de esta orientación: ${precision}${uniqMissing.length?` (falta: ${uniqMissing.join(', ')})`:''}.`);
  const understood=[syms.length?syms.map(s=>s.name.toLowerCase()).join(' + '):null,duration?`desde ${duration.replace(/^desde /,'')}`:null,intensity!==null?`intensidad ${intensity}/10`:null,temp!==null?`temperatura ${temp}°C`:null,age?`${age} años`:null].filter(Boolean);
  if(understood.length)parts.push(`Lo que entendí: ${understood.join(' · ')}. Si algo está mal, corrígeme y afino la respuesta.`);
  if(isDanger)parts.push(`🚨 URGENCIA: detecté ${red.join(', ')}. Llama al 911 o ve a urgencias ahora. No esperes a que se quite solo.${has('quiero morir','hacerme dano','suicid')?' Línea de la Vida: 800 911 2000 (gratis en México).':''}`);
  else if(yellow.length)parts.push(`🟡 Revísate hoy: ${yellow.join(', ')}. Si empeora, urgencias.`);
  if(pregnant)parts.push('🤰 En embarazo: sangrado, dolor fuerte, vista borrosa, hinchazón brusca o que el bebé se mueva menos se revisa hoy. No tomes medicamentos nuevos sin preguntar.');
  if(child)parts.push('🧒 En niños importa cómo se ve: si no despierta bien, no toma líquidos, respira rápido o hundido, o es menor de 3 meses con fiebre, urgencias ya. Nunca aspirina en niños.');
  if(syms.length>1)parts.push(`Me dijiste ${syms.length} síntomas: ${syms.map(s=>s.name).join(', ')}. Los reviso juntos, porque combinados pueden cambiar la urgencia.`);
  syms.forEach((s,i)=>{
    parts.push(`${syms.length>1?(i+1)+') ':''}${s.icon} ${s.name} — qué puede ser (no es diagnóstico): ${s.simple}\n✅ Qué hacer ahora: ${s.casa}\n⛔ Evita: ${s.no}\n🚑 Urgencias si: ${s.urg}`);
  });
  if(syms.length>1)parts.push('Si los síntomas empeoran juntos, no puedes tomar líquidos, te falta el aire o el dolor se hace fuerte, busca atención hoy en persona.');
  if(med){parts.push(`💊 ${med.name}: sirve para ${med.para} ${med.simple}`);parts.push(`⚠️ Cuidado: ${med.cuidado} No te doy una dosis personal sin receta: sigue la etiqueta o lo que te recetaron y confirma alergias, embarazo y otras enfermedades.`);}
  if(!sym&&!med)parts.push('Con esos datos no puedo afinar sin adivinar. Dime todos tus síntomas juntos, desde cuándo, intensidad 1 a 10, temperatura si hay fiebre, tu edad y qué medicamentos tomas. Con eso te oriento preciso.');
  if(ctx.allergies&&!/ninguna|no\b/i.test(ctx.allergies))parts.push(`📌 Tomé en cuenta tu alergia guardada: ${ctx.allergies}. Avísala antes de cualquier medicamento.`);
  if(ctx.conditions)parts.push(`📌 Tomé en cuenta tus enfermedades guardadas: ${ctx.conditions}. Pueden cambiar qué medicamento es seguro.`);
  if(uniqMissing.length&&!isDanger)parts.push(`Para afinar más, respóndeme: ${uniqMissing.join(', ')}.`);
  parts.push(`Qué llevar a tu cita: ${spec.llevar}`);
  parts.push('⚠️ No soy un médico real y esto no es un diagnóstico. No sustituye una consulta. Si empeoras, busca atención en persona.');
  const semaforo=isDanger?{nivel:'rojo',emoji:'🔴',texto:'Urgencia: llama al 911 o ve a urgencias ahora'}:yellow.length?{nivel:'amarillo',emoji:'🟡',texto:'Revísate hoy: si empeora, urgencias'}:{nivel:'verde',emoji:'🟢',texto:'Sin señal de urgencia en lo que escribiste; vigila y si empeora busca atención'};
  const spoken=(isDanger?`Escúchame con atención. Es una urgencia. Detecté ${red.join(', ')}. Llama al 911, o ve a urgencias ahora mismo. No esperes. `:`Te explico con calma. ${semaforo.texto}. `)+(sym?`${syms.length>1?`Me dijiste ${syms.length} síntomas: ${syms.map(s=>s.name).join(', ')}. Los reviso juntos. `:''}Sobre ${sym.name.toLowerCase()}: ${sym.simple} Lo que puedes hacer ahora es esto. ${sym.casa} Y ve a urgencias si pasa esto: ${sym.urg}`:med?`Sobre ${med.name.toLowerCase()}: sirve para ${med.para} Ten cuidado con esto: ${med.cuidado}`:'Para orientarte bien, sin adivinar, necesito un poco más. Dime tu síntoma principal, desde cuándo lo tienes, la intensidad del 1 al 10, y tu edad.');
  const chips=isDanger?['Ya llamé al 911','Estoy en urgencias']:uniqMissing.includes('desde cuándo')?['Desde hoy','Desde ayer','Hace 3 días','Hace 1 semana']:uniqMissing.includes('temperatura exacta')?['Temperatura 38 grados','Temperatura 38.5 grados','Temperatura 39 grados','No tengo termómetro']:['Intensidad 3 de 10','Intensidad 6 de 10','Intensidad 9 de 10','¿Qué puedo tomar?','¿Cuándo voy a urgencias?'];
  return {specialty:spec,answer:parts.join('\n\n'),spoken:spoken.slice(0,650),precision,missing:uniqMissing,detected:{symptom:sym?.id||null,secondSymptom:sym2?.id||null,symptoms:symIds,med:med?.id||null,temp,intensity,duration,age},symptoms:syms.map(s=>({id:s.id,name:s.name,icon:s.icon})),danger:isDanger,semaforo,chips};
}
app.get('/health',async(req,res)=>{let db=false;try{await q('SELECT 1');db=true}catch{}res.status(db?200:503).json({ok:db,app:'medico-virtual',db,specialties:SPECIALTIES.length,symptoms:SYMPTOMS.length,meds:MEDS.length,guides:GUIDES.length,farmacia:FARMACIA.length,farmaciaRx:FARMACIA.filter(x=>x.requiresRx).length,plans:Object.values(PLANS),trialDays:TRIAL_DAYS,content:CONTENT_REVIEW,legal:LEGAL_VERSION,uptimeSec:Math.round(process.uptime())})});
app.get('/privacidad',(req,res)=>res.type('html').send(PRIVACIDAD));
app.get('/terminos',(req,res)=>res.type('html').send(TERMINOS));
app.get('/consentimiento',(req,res)=>res.type('html').send(CONSENTIMIENTO));
app.get('/api/payment',(req,res)=>res.json({payment:paymentInfo()}));
app.get('/api/content',(req,res)=>res.json({specialties:SPECIALTIES,symptoms:SYMPTOMS,meds:MEDS,redFlags:RED_FLAGS,guides:GUIDES,contentReview:CONTENT_REVIEW}));
app.post('/api/register',rate(10,15),async(req,res)=>{try{const{username,name,password,founderCode,email,consent,adult}=req.body||{};
  const un=norm(username).trim(); if(!/^[a-z0-9._-]{3,30}$/.test(un))return res.status(400).json({error:'Usuario de 3 a 30 letras/números, sin espacios'});
  if(!password||password.length<8)return res.status(400).json({error:'Contraseña de al menos 8 letras'});
  if(consent!==true||adult!==true)return res.status(400).json({error:'Acepta el aviso de privacidad, el consentimiento de datos de salud y que eres mayor de 18 años (o estás con tu tutor).'});
  const em=(email||'').trim().toLowerCase(); if(em&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em))return res.status(400).json({error:'Correo no válido'});
  const isFounder=Boolean(process.env.FOUNDER_CLAIM_CODE&&founderCode&&founderCode===process.env.FOUNDER_CLAIM_CODE);
  const recovery='DC-'+crypto.randomBytes(6).toString('hex').toUpperCase();
  const trialUntil=isFounder?null:new Date(Date.now()+TRIAL_DAYS*86400000).toISOString();
  const r=await q('INSERT INTO users(username,name,pass,founder,email,consent_at,consent_version,recovery_hash,member_until,trial_until) VALUES($1,$2,$3,$4,$5,now(),$6,$7,$8,$8) RETURNING id,username,name,founder,email,member_until,trial_until',[un,(name||username).slice(0,80),hash(password),isFounder,em||null,LEGAL_VERSION,sha(recovery),trialUntil]);
  await makeSession(res,r.rows[0].id);res.json({user:publicUser(r.rows[0]),payment:paymentInfo(),trialDays:TRIAL_DAYS,trialNote:isFounder?null:`🎁 Tienes 1 día gratis de acceso libre, sin tarjeta. Después: $27 por semana, $60 cada 15 días o $100 al mes.`,recoveryCode:recovery,recoveryNote:'Guarda tu código de recuperación en un lugar seguro: sirve para recuperar tu cuenta si olvidas tu contraseña. No se vuelve a mostrar.'})}catch(e){res.status(400).json({error:'Ese usuario ya existe o hubo un error'})}});
app.post('/api/login',rate(15,15),async(req,res)=>{try{const{username,password}=req.body||{};const r=await q('SELECT * FROM users WHERE username=$1',[norm(username).trim()]);const u=r.rows[0];if(!u||!verify(password,u.pass))return res.status(401).json({error:'Usuario o contraseña incorrectos'});await makeSession(res,u.id);res.json({user:publicUser(u),payment:paymentInfo()})}catch(e){res.status(500).json({error:'Error del servidor'})}});
app.post('/api/forgot',rate(5,15),async(req,res)=>{try{const un=norm(req.body?.username).trim();const u=(await q('SELECT * FROM users WHERE username=$1',[un])).rows[0];
  if(u&&u.email){const token=crypto.randomBytes(24).toString('hex');await q("UPDATE users SET reset_hash=$1,reset_until=now()+interval '1 hour' WHERE id=$2",[sha(token),u.id]);
    if(process.env.BREVO_API_KEY&&process.env.ALERT_FROM_EMAIL){try{await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':process.env.BREVO_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({sender:{email:process.env.ALERT_FROM_EMAIL,name:'Doctor Claro'},to:[{email:u.email}],subject:'Recupera tu cuenta de Doctor Claro',textContent:`Usa este código en la app en 1 hora: ${token}`})})}catch{}}}
  res.json({ok:true,note:'Si la cuenta existe y tiene correo, te enviamos un código. También puedes usar tu código de recuperación DC-…'})}catch{res.json({ok:true})}});
app.post('/api/reset',rate(10,15),async(req,res)=>{try{const{username,code,password}=req.body||{};if(!password||password.length<8)return res.status(400).json({error:'Contraseña de al menos 8 letras'});
  const u=(await q('SELECT * FROM users WHERE username=$1',[norm(username).trim()])).rows[0];if(!u)return res.status(400).json({error:'Código no válido'});
  const okRecovery=u.recovery_hash&&sha(String(code||'').trim().toUpperCase())===u.recovery_hash;
  const okReset=u.reset_hash&&sha(String(code||'').trim())===u.reset_hash&&u.reset_until&&new Date(u.reset_until)>new Date();
  if(!okRecovery&&!okReset)return res.status(400).json({error:'Código no válido o vencido'});
  const recovery='DC-'+crypto.randomBytes(6).toString('hex').toUpperCase();
  await q('UPDATE users SET pass=$1,reset_hash=NULL,reset_until=NULL,recovery_hash=$2 WHERE id=$3',[hash(password),sha(recovery),u.id]);
  await q('DELETE FROM sessions WHERE user_id=$1',[u.id]);await makeSession(res,u.id);
  res.json({ok:true,recoveryCode:recovery,note:'Contraseña cambiada. Guarda tu nuevo código de recuperación.'})}catch{res.status(500).json({error:'Error del servidor'})}});
app.post('/api/logout',async(req,res)=>{const t=cookies(req).med_session;if(t)await q('DELETE FROM sessions WHERE token=$1',[t]);res.setHeader('Set-Cookie','med_session=; Path=/; Max-Age=0');res.json({ok:true})});
app.get('/api/me',auth,(req,res)=>res.json({user:publicUser(req.user),payment:paymentInfo()}));
app.post('/api/ask',rate(20,15),async(req,res)=>{try{const{specialty}=req.body||{};let text=String(req.body?.text||'').trim();
  const selectedSymptoms=(Array.isArray(req.body?.symptoms)?req.body.symptoms:[]).map(String).filter(id=>SYMPTOMS.some(s=>s.id===id)).slice(0,10);
  if(selectedSymptoms.length){const names=selectedSymptoms.map(id=>SYMPTOMS.find(s=>s.id===id).name);text=`Tengo estos síntomas: ${names.join(', ')}.${text?' '+text:''}`}
  if(text.length<3||text.length>2000)return res.status(400).json({error:'Elige tus síntomas o escribe tu pregunta'});
  let uid=null,user=null,ctx={};const t=cookies(req).med_session;if(t){const r=await q('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1',[t]);user=r.rows[0]||null;uid=user?.id||null;if(uid){const pr=await q('SELECT age,allergies,conditions FROM profiles WHERE user_id=$1',[uid]);ctx=pr.rows[0]||{}}}
  const out=answerDoctor(text,specialty,{...ctx,symptoms:selectedSymptoms});
  let guestFree=false;
  if(!isActive(user)&&!out.danger){
    if(user)return res.status(402).json({error:'Tu día gratis terminó. Sigue por $27 por semana, $60 cada 15 días o $100 al mes.',payment:paymentInfo(),user:publicUser(user),paywall:true});
    // 1 consulta gratis sin registro, antiabuso: cookie + IP/UA hasheados, 1 por 30 días
    let gid=cookies(req).dc_guest; if(!gid){gid=crypto.randomBytes(16).toString('hex');res.setHeader('Set-Cookie',`dc_guest=${gid}; Path=/; Max-Age=${30*86400}; HttpOnly; SameSite=Lax${process.env.NODE_ENV==='production'?'; Secure':''}`)}
    const gh=sha(gid), ih=sha(String(req.ip||'')+'|'+String(req.headers['user-agent']||'').slice(0,120));
    const prev=await q("SELECT id FROM guest_asks WHERE (guest_hash=$1 OR ip_hash=$2) AND created_at>now()-interval '30 days' LIMIT 1",[gh,ih]);
    if(prev.rows[0])return res.status(402).json({error:'Ya usaste tu consulta gratis. Regístrate: 1 día gratis de acceso libre, sin tarjeta. Después $27 por semana.',payment:paymentInfo(),paywall:true,guestUsed:true});
    await q('INSERT INTO guest_asks(guest_hash,ip_hash) VALUES($1,$2)',[gh,ih]); guestFree=true;
  }
  await q('INSERT INTO chats(user_id,specialty,question,answer) VALUES($1,$2,$3,$4)',[uid,out.specialty.id,text,out.answer]);
  res.json({...out,guestFree,paywall:guestFree?{titulo:'¿Quieres seguir preguntando?',texto:'Regístrate y tienes 1 día gratis de acceso libre, sin tarjeta. Después: $27 por semana, $60 cada 15 días o $100 al mes.',precioSemana:27,trialDays:TRIAL_DAYS}:null})}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/my',requireActive,async(req,res)=>{const[profile,meds,logs,chats]=await Promise.all([
  q('SELECT * FROM profiles WHERE user_id=$1',[req.user.id]),q('SELECT * FROM my_meds WHERE user_id=$1 ORDER BY id DESC',[req.user.id]),
  q('SELECT * FROM symptom_log WHERE user_id=$1 ORDER BY id DESC LIMIT 50',[req.user.id]),q('SELECT * FROM chats WHERE user_id=$1 ORDER BY id DESC LIMIT 30',[req.user.id])]);
  res.json({user:req.user,profile:profile.rows[0]||null,meds:meds.rows,logs:logs.rows,chats:chats.rows})});
app.post('/api/profile',requireActive,async(req,res)=>{const{age,allergies,conditions,notes}=req.body;await q(`INSERT INTO profiles(user_id,age,allergies,conditions,notes) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id) DO UPDATE SET age=$2,allergies=$3,conditions=$4,notes=$5`,[req.user.id,age,allergies,conditions,notes]);res.json({ok:true})});
app.post('/api/my-meds',requireActive,async(req,res)=>{const{name,dose,when_text}=req.body;if(!name)return res.status(400).json({error:'Nombre del medicamento'});const r=await q('INSERT INTO my_meds(user_id,name,dose,when_text) VALUES($1,$2,$3,$4) RETURNING *',[req.user.id,name,dose,when_text]);res.json(r.rows[0])});
app.delete('/api/my-meds/:id',requireActive,async(req,res)=>{await q('DELETE FROM my_meds WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);res.json({ok:true})});
app.post('/api/log',requireActive,async(req,res)=>{const{symptom,symptoms,level,note}=req.body||{};
  const list=(Array.isArray(symptoms)&&symptoms.length?symptoms:String(symptom||'').split(/[,;]/)).map(x=>String(x).trim().slice(0,120)).filter(Boolean).slice(0,10);
  if(!list.length)return res.status(400).json({error:'Síntoma'});
  const logs=[];for(const one of list){const r=await q('INSERT INTO symptom_log(user_id,symptom,level,note) VALUES($1,$2,$3,$4) RETURNING *',[req.user.id,one,level||null,note]);logs.push(r.rows[0])}
  res.json({...logs[0],logs,count:logs.length})});

app.get('/api/account/export',auth,async(req,res)=>{const uid=req.user.id;const[profile,meds,logs,chats,payments,prescriptions,pharmacyOrders]=await Promise.all([q('SELECT age,allergies,conditions,notes FROM profiles WHERE user_id=$1',[uid]),q('SELECT name,dose,when_text,created_at FROM my_meds WHERE user_id=$1',[uid]),q('SELECT symptom,level,note,created_at FROM symptom_log WHERE user_id=$1 ORDER BY id',[uid]),q('SELECT specialty,question,answer,created_at FROM chats WHERE user_id=$1 ORDER BY id',[uid]),q('SELECT folio,plan,amount,method,status,created_at,confirmed_at FROM payments WHERE user_id=$1 ORDER BY id',[uid]),q('SELECT id,reading,detected,note,status,created_at FROM prescriptions WHERE user_id=$1 ORDER BY id',[uid]),q('SELECT folio,items,total,delivery,status,created_at FROM pharmacy_orders WHERE user_id=$1 ORDER BY id',[uid])]);
  res.set('Content-Disposition','attachment; filename="doctor-claro-mis-datos.json"');res.json({exportedAt:new Date().toISOString(),user:publicUser(req.user),profile:profile.rows[0]||null,meds:meds.rows,logs:logs.rows,chats:chats.rows,payments:payments.rows,prescriptions:prescriptions.rows,pharmacyOrders:pharmacyOrders.rows})});
app.post('/api/account/change-password',auth,rate(10,15),async(req,res)=>{const{password,newPassword}=req.body||{};if(!newPassword||newPassword.length<8)return res.status(400).json({error:'Nueva contraseña de al menos 8 letras'});
  const u=(await q('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];if(!verify(password,u.pass))return res.status(401).json({error:'Contraseña actual incorrecta'});
  await q('UPDATE users SET pass=$1 WHERE id=$2',[hash(newPassword),u.id]);await q('DELETE FROM sessions WHERE user_id=$1 AND token<>$2',[u.id,cookies(req).med_session]);res.json({ok:true})});
app.delete('/api/account',auth,rate(5,15),async(req,res)=>{const u=(await q('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];
  if(u.founder)return res.status(400).json({error:'La cuenta fundadora no se borra desde la app.'});
  if(!verify(req.body?.password,u.pass))return res.status(401).json({error:'Escribe tu contraseña para borrar tu cuenta'});
  for(const t of ['chats','symptom_log','my_meds','profiles','sessions','payments','support_tickets','prescriptions','pharmacy_orders','appointments','reviews','reminders','appointment_messages','e_prescriptions','doctor_questions','favorites'])await q(`DELETE FROM ${t} WHERE user_id=$1`,[u.id]);
  await q('DELETE FROM users WHERE id=$1',[u.id]);res.setHeader('Set-Cookie','med_session=; Path=/; Max-Age=0');res.json({ok:true,note:'Tu cuenta y tu historial fueron borrados.'})});

// --- Receta con foto + Farmacia Virtual integrada + Médicos en México ---
function detectMeds(text){const t=norm(text||'');const found=[];
 for(const m of MEDS){if(norm(m.keys+' '+m.name).split(/\s+/).some(k=>k.length>4&&t.includes(k)))found.push(m.name)}
 for(const f of FARMACIA){const base=norm(f.name).replace(/\d+.*$/,'').trim();if(base.length>5&&t.includes(base)&&!found.includes(f.name))found.push(f.name);if(found.length>=12)break}
 return [...new Set(found)].slice(0,12)}
async function readPrescription(photo,mime,manual){
 if(process.env.GEMINI_API_KEY){try{
  const model=process.env.GEMINI_MODEL||'gemini-3.8-flash';
  const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,{method:'POST',headers:{'x-goog-api-key':process.env.GEMINI_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({contents:[{parts:[{text:'Lee esta receta médica en español simple, como para 12 años. Lista SOLO lo que se ve: medicamento, dosis e indicación tal como están escritos. Si algo no se lee, di "no se lee". No diagnostiques, no cambies dosis, no recomiendes medicamentos. Termina con: Verifica con tu médico o farmacéutico antes de tomar algo.'},{inline_data:{mime_type:mime,data:photo}}]}]})});
  const d=await r.json();const txt=d?.candidates?.[0]?.content?.parts?.map(x=>x.text).join('\n');
  if(txt)return{reading:txt,source:'ia'};
 }catch(e){console.error('[receta]',e.message)}}
 const det=detectMeds(manual);
 return{reading:manual?`Lo que escribiste de tu receta:\n${manual}\n\nMedicamentos reconocidos: ${det.join(', ')||'ninguno seguro'}.\nVerifica con tu médico o farmacéutico antes de tomar algo.`:'Foto guardada. Escribe abajo lo que dice tu receta para explicártelo simple, o la farmacia la revisará al surtir. Verifica con tu médico o farmacéutico antes de tomar algo.',source:'manual'}}
app.get('/api/farmacia',(req,res)=>{const qy=norm(req.query.q||'');const cat=req.query.cat||'';
 let items=FARMACIA.filter(f=>(!cat||f.category===cat)&&(!qy||norm(f.name+' '+f.presentation+' '+f.category).includes(qy)));
 res.json({total:FARMACIA.length,rx:FARMACIA.filter(x=>x.requiresRx).length,categories:[...new Set(FARMACIA.map(x=>x.category))],items:items.slice(0,120).map(f=>({...f,img:FAR_IMG[f.name]||null})),
 note:'Precios de referencia de tu Farmacia Virtual; se confirman al surtir. Lo marcado «Con receta» NO se vende sin receta verificada. Antibióticos y controlados solo con receta válida.'})});
app.post('/api/prescriptions',requireActive,rate(20,15),async(req,res)=>{try{
 const{photo,note,manual}=req.body||{};const m=String(photo||'').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
 if(!m)return res.status(400).json({error:'Sube una foto de tu receta (JPG o PNG).'});
 if(m[2].length>1400000)return res.status(400).json({error:'Foto muy grande. Tómala de nuevo, se comprime sola.'});
 const out=await readPrescription(m[2],m[1],String(manual||'').slice(0,2000));
 const detected=detectMeds((out.reading||'')+' '+(manual||''));
 const r=await q('INSERT INTO prescriptions(user_id,photo,reading,detected,note) VALUES($1,$2,$3,$4,$5) RETURNING id,reading,detected,status,created_at',[req.user.id,photo,out.reading,JSON.stringify(detected),String(note||'').slice(0,500)]);
 res.status(201).json({ok:true,prescription:r.rows[0],detected,source:out.source,
  farmaciaMatches:FARMACIA.map(f=>({...f,img:FAR_IMG[f.name]||null})).filter(f=>detected.some(d=>norm(f.name).includes(norm(d).split(' ')[0]))).slice(0,12),
  aviso:'Lectura simple de apoyo: puede equivocarse. No cambies dosis. La farmacia verifica tu receta antes de surtir lo que la requiere.'});
}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/prescriptions',requireActive,async(req,res)=>{const r=await q('SELECT id,reading,detected,note,status,created_at FROM prescriptions WHERE user_id=$1 ORDER BY id DESC LIMIT 20',[req.user.id]);res.json({prescriptions:r.rows})});
app.get('/api/prescriptions/:id/photo',auth,async(req,res)=>{const r=await q('SELECT photo FROM prescriptions WHERE id=$1 AND (user_id=$2 OR $3)',[req.params.id,req.user.id,!!req.user.founder]);if(!r.rows[0])return res.status(404).json({error:'No encontrada'});const m=r.rows[0].photo.match(/^data:(image\/\w+);base64,(.+)$/);res.type(m[1]).set('Cache-Control','private,no-store').send(Buffer.from(m[2],'base64'))});
app.delete('/api/prescriptions/:id',requireActive,async(req,res)=>{await q('DELETE FROM prescriptions WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);res.json({ok:true})});
app.post('/api/farmacia/order',requireActive,rate(20,15),async(req,res)=>{try{
 const itemsIn=Array.isArray(req.body?.items)?req.body.items.slice(0,30):[];
 if(!itemsIn.length)return res.status(400).json({error:'Agrega productos de la farmacia.'});
 const items=[];let total=0,needsRx=false;
 for(const it of itemsIn){const f=FARMACIA.find(x=>x.id===Number(it.id));if(!f)return res.status(400).json({error:'Producto no válido'});
  const qty=Math.min(10,Math.max(1,Number(it.qty)||1));items.push({id:f.id,name:f.name,presentation:f.presentation,price:f.price,qty,requiresRx:f.requiresRx});total+=f.price*qty;if(f.requiresRx)needsRx=true}
 let rxId=Number(req.body?.prescriptionId)||null;
 if(needsRx){if(!rxId)return res.status(400).json({error:'Tu pedido trae medicamentos con receta: sube primero la foto de tu receta y elígela. Sin receta verificada no se surten.'});
  const rx=(await q('SELECT id FROM prescriptions WHERE id=$1 AND user_id=$2',[rxId,req.user.id])).rows[0];if(!rx)return res.status(400).json({error:'Esa receta no es tuya o no existe.'})}
 const folio='FAR-'+Date.now().toString(36).toUpperCase()+'-'+crypto.randomInt(1000,10000);
 const status=needsRx?'pendiente_verificacion_receta':'pendiente';
 await q('INSERT INTO pharmacy_orders(folio,user_id,items,total,delivery,address,phone,prescription_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
  [folio,req.user.id,JSON.stringify(items),total.toFixed(2),req.body?.delivery==='domicilio'?'domicilio':'recoger',String(req.body?.address||'').slice(0,300),String(req.body?.phone||'').slice(0,30),rxId,status]);
 const info=paymentInfo();
 res.status(201).json({ok:true,folio,total:+total.toFixed(2),status,needsRx,concepto:'farmacia',clabe:info.clabe,titular:info.titular,
  whatsapp:'https://wa.me/529981838125?text='+encodeURIComponent(`Pedido Farmacia Doctor Claro ${folio} por $${total.toFixed(2)} MXN. ${needsRx?'Ya subí mi receta en la app para verificación.':''}`),
  note:needsRx?'Pedido recibido. Primero se verifica tu receta; no pagues hasta que te confirmen que se puede surtir.':'Pedido recibido. Te confirman existencia y total final antes de surtir.'});
}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/farmacia/orders',requireActive,async(req,res)=>{const r=await q('SELECT folio,items,total,delivery,status,prescription_id,created_at FROM pharmacy_orders WHERE user_id=$1 ORDER BY id DESC LIMIT 20',[req.user.id]);res.json({orders:r.rows})});
app.get('/api/founder/farmacia',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
 const r=await q('SELECT o.*,u.username FROM pharmacy_orders o JOIN users u ON u.id=o.user_id ORDER BY o.id DESC LIMIT 50');res.json({orders:r.rows})});
app.post('/api/founder/farmacia/decide',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
 const st=['verificada','surtida','rechazada','pendiente'].includes(req.body?.status)?req.body.status:null;if(!st)return res.status(400).json({error:'Estado no válido'});
 await q('UPDATE pharmacy_orders SET status=$1 WHERE id=$2',[st,Number(req.body.orderId)]);
 if(st==='verificada')await q("UPDATE prescriptions SET status='verificada' WHERE id=(SELECT prescription_id FROM pharmacy_orders WHERE id=$1)",[Number(req.body.orderId)]);
 res.json({ok:true})});
const ESTADOS_MX=['Aguascalientes','Baja California','Baja California Sur','Campeche','Chiapas','Chihuahua','Ciudad de México','Coahuila','Colima','Durango','Estado de México','Guanajuato','Guerrero','Hidalgo','Jalisco','Michoacán','Morelos','Nayarit','Nuevo León','Oaxaca','Puebla','Querétaro','Quintana Roo','San Luis Potosí','Sinaloa','Sonora','Tabasco','Tamaulipas','Tlaxcala','Veracruz','Yucatán','Zacatecas'];
app.get('/api/medicos',(req,res)=>{const estado=String(req.query.estado||'').slice(0,60),ciudad=String(req.query.ciudad||'').slice(0,80),esp=String(req.query.especialidad||'').slice(0,80),tipo=String(req.query.tipo||'médico').slice(0,40);
 const lugar=[ciudad,estado,'México'].filter(Boolean).join(', ');
 const buscar=q=>({label:q,maps:'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(q)});
 const base=`${tipo} ${esp}`.trim();
 res.json({estados:ESTADOS_MX,especialidades:SPECIALTIES.map(s=>s.name),lugar,
  nota:'Directorio por búsqueda en Google Maps de todo México: no inventamos médicos. Verifica cédula, reseñas y llama antes de ir. Urgencias: 911.',
  enlaces:[buscar(`${base} en ${lugar}`),buscar(`consultorio ${esp||'médico'} cerca de ${lugar}`),buscar(`hospital en ${lugar}`),buscar(`clínica en ${lugar}`),buscar(`urgencias 24 horas en ${lugar}`),buscar(`farmacia en ${lugar}`)]})});

// --- Citas, perfiles médicos, reseñas, videoconsulta, recordatorios ---
// Funciones tipo directorio médico (sin copiar textos ni marca de nadie).
// Sin GPS: la búsqueda es por estado/ciudad escritos por la persona.
const SLOTS=['09:00','10:00','11:00','12:00','13:00','16:00','17:00','18:00','19:00'];
async function doctorCard(d){
 const r=(await q('SELECT rating FROM reviews WHERE doctor_id=$1',[d.id])).rows;
 const avg=r.length?+(r.reduce((a,x)=>a+x.rating,0)/r.length).toFixed(1):null;
 return {...d,rating:avg,reviews:r.length,modes:String(d.modes||'').split(',').filter(Boolean)}}
app.get('/api/doctors',async(req,res)=>{try{
 const qy=norm(req.query.q||''),esp=norm(req.query.specialty||''),st=norm(req.query.state||''),mode=req.query.mode||'',sort=req.query.sort||'rating';
 let rows=(await q('SELECT * FROM doctor_profiles WHERE verified=TRUE AND active=TRUE ORDER BY id')).rows;
 rows=rows.filter(d=>(!qy||norm(d.name+' '+d.specialty+' '+d.city+' '+d.state+' '+(d.services||'')).includes(qy))&&(!esp||norm(d.specialty).includes(esp))&&(!st||norm(d.state||'').includes(st))&&(!mode||String(d.modes).includes(mode)));
 let cards=[];for(const d of rows)cards.push(await doctorCard(d));
 if(sort==='price')cards.sort((a,b)=>(a.price||0)-(b.price||0));else cards.sort((a,b)=>(b.rating||0)-(a.rating||0)||b.reviews-a.reviews);
 res.json({doctors:cards,slots:SLOTS,note:cards.length?'Perfiles verificados por Doctor Claro. Revisa cédula y reseñas antes de agendar.':'Aún no hay perfiles médicos verificados publicados. Mientras, busca médicos en todo México en la pestaña Médicos (Google Maps, sin GPS).'})}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/doctors/:id',async(req,res)=>{const d=(await q('SELECT * FROM doctor_profiles WHERE id=$1 AND verified=TRUE AND active=TRUE',[req.params.id])).rows[0];
 if(!d)return res.status(404).json({error:'Perfil no encontrado'});
 const rev=(await q('SELECT r.rating,r.comment,r.created_at,u.name FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.doctor_id=$1 ORDER BY r.id DESC LIMIT 30',[d.id])).rows;
 res.json({doctor:await doctorCard(d),reviews:rev,slots:SLOTS})});
app.post('/api/doctors',auth,rate(10,15),async(req,res)=>{try{
 const b=req.body||{};if(!b.name||!b.specialty)return res.status(400).json({error:'Nombre y especialidad del médico'});
 const modes=['video','presencial','chat'].filter(m=>String(b.modes||'video,presencial,chat').includes(m)).join(',')||'video';
 const verified=!!req.user.founder&&b.verified===true;
 const r=await q('INSERT INTO doctor_profiles(user_id,name,specialty,cedula,bio,price,city,state,modes,services,languages,experience,insurances,verified) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *',
  [req.user.founder?null:req.user.id,String(b.name).slice(0,100),String(b.specialty).slice(0,80),String(b.cedula||'').slice(0,40),String(b.bio||'').slice(0,800),Math.max(0,Number(b.price)||0),String(b.city||'').slice(0,80),String(b.state||'').slice(0,60),modes,String(b.services||'').slice(0,400),String(b.languages||'Español').slice(0,120),Math.max(0,Number(b.experience)||0),String(b.insurances||'').slice(0,200),verified]);
 res.status(201).json({ok:true,doctor:r.rows[0],note:verified?'Perfil publicado y verificado.':'Perfil recibido: se publica cuando Doctor Claro verifique la cédula.'})}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/founder/doctors',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
 const rows=(await q('SELECT * FROM doctor_profiles ORDER BY id DESC LIMIT 100')).rows;res.json({doctors:rows})});
app.post('/api/founder/doctors/decide',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
 const id=Number(req.body?.doctorId);if(!id)return res.status(400).json({error:'Médico'});
 if(req.body?.action==='verify')await q('UPDATE doctor_profiles SET verified=TRUE,active=TRUE WHERE id=$1',[id]);
 else if(req.body?.action==='hide')await q('UPDATE doctor_profiles SET active=FALSE WHERE id=$1',[id]);
 else if(req.body?.action==='show')await q('UPDATE doctor_profiles SET active=TRUE WHERE id=$1',[id]);
 else return res.status(400).json({error:'Acción no válida'});res.json({ok:true})});
app.get('/api/doctors/:id/slots',async(req,res)=>{const date=String(req.query.date||'');
 const booked=(await q("SELECT time FROM appointments WHERE doctor_id=$1 AND date=$2 AND status IN ('pendiente','confirmada')",[req.params.id,date])).rows.map(x=>x.time);
 res.json({date,slots:SLOTS.map(t=>({time:t,free:!booked.includes(t)}))})});
function apptOut(a){const out={...a};out.videoLink=(a.mode==='video'&&a.status==='confirmada'&&a.video_room)?'https://meet.jit.si/'+a.video_room:null;delete out.video_room;return out}
app.post('/api/appointments',requireActive,rate(20,15),async(req,res)=>{try{
 const b=req.body||{};const doc=(await q('SELECT * FROM doctor_profiles WHERE id=$1 AND verified=TRUE AND active=TRUE',[Number(b.doctorId)])).rows[0];
 if(!doc)return res.status(400).json({error:'Elige un médico verificado'});
 if(!['video','presencial','chat'].includes(b.mode)||!String(doc.modes).includes(b.mode))return res.status(400).json({error:'Ese médico no ofrece ese tipo de consulta'});
 if(!/^\d{4}-\d{2}-\d{2}$/.test(b.date||'')||!SLOTS.includes(b.time))return res.status(400).json({error:'Elige fecha y horario'});
 if(new Date(b.date+'T'+b.time+':00')<new Date())return res.status(400).json({error:'Ese horario ya pasó'});
 const clash=(await q("SELECT id FROM appointments WHERE doctor_id=$1 AND date=$2 AND time=$3 AND status IN ('pendiente','confirmada')",[doc.id,b.date,b.time])).rows[0];
 if(clash)return res.status(409).json({error:'Ese horario ya está ocupado. Elige otro.'});
 const folio='CITA-'+Date.now().toString(36).toUpperCase()+'-'+crypto.randomInt(1000,10000);
 const room='doctorclaro-'+crypto.randomBytes(9).toString('hex');
 const r=await q('INSERT INTO appointments(folio,user_id,doctor_id,mode,date,time,reason,video_room) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
  [folio,req.user.id,doc.id,b.mode,b.date,b.time,String(b.reason||'').slice(0,500),room]);
 // Recordatorio automático 1 hora antes
 await q('INSERT INTO reminders(user_id,title,kind,when_at,note) VALUES($1,$2,$3,$4,$5)',
  [req.user.id,`Cita con ${doc.name}`, 'cita', b.date+'T'+b.time, `Folio ${folio} · ${b.mode}. Llega 10 minutos antes.`]);
 res.status(201).json({ok:true,appointment:apptOut(r.rows[0]),doctor:doc.name,price:doc.price,
  note:'Cita solicitada. Cuando se confirme, aquí verás el botón de videoconsulta si elegiste video. Te dejamos un recordatorio.'})}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/appointments',requireActive,async(req,res)=>{
 const rows=(await q('SELECT a.*,d.name doctor_name,d.specialty,d.price FROM appointments a JOIN doctor_profiles d ON d.id=a.doctor_id WHERE a.user_id=$1 ORDER BY a.date DESC,a.time DESC LIMIT 50',[req.user.id])).rows;
 res.json({appointments:rows.map(apptOut)})});
app.put('/api/appointments/:id',requireActive,async(req,res)=>{try{
 const a=(await q('SELECT * FROM appointments WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id])).rows[0];
 if(!a||!['pendiente','confirmada'].includes(a.status))return res.status(400).json({error:'Esa cita ya no se puede mover'});
 const{date,time}=req.body||{};if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||!SLOTS.includes(time))return res.status(400).json({error:'Elige fecha y horario'});
 const clash=(await q("SELECT id FROM appointments WHERE doctor_id=$1 AND date=$2 AND time=$3 AND id<>$4 AND status IN ('pendiente','confirmada')",[a.doctor_id,date,time,a.id])).rows[0];
 if(clash)return res.status(409).json({error:'Ese horario ya está ocupado'});
 await q("UPDATE appointments SET date=$1,time=$2,status='pendiente' WHERE id=$3",[date,time,a.id]);
 res.json({ok:true,note:'Cita reagendada, queda pendiente de confirmar.'})}catch(e){res.status(500).json({error:e.message})}});
app.delete('/api/appointments/:id',requireActive,async(req,res)=>{
 await q("UPDATE appointments SET status='cancelada' WHERE id=$1 AND user_id=$2 AND status IN ('pendiente','confirmada')",[req.params.id,req.user.id]);
 res.json({ok:true,note:'Cita cancelada.'})});
app.get('/api/founder/appointments',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
 const rows=(await q('SELECT a.*,d.name doctor_name,u.username,u.name patient FROM appointments a JOIN doctor_profiles d ON d.id=a.doctor_id JOIN users u ON u.id=a.user_id ORDER BY a.date,a.time LIMIT 100')).rows;
 res.json({appointments:rows.map(apptOut)})});
app.post('/api/founder/appointments/decide',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
 const st=['confirmada','cancelada','completada','pendiente'].includes(req.body?.status)?req.body.status:null;
 if(!st)return res.status(400).json({error:'Estado no válido'});
 await q('UPDATE appointments SET status=$1 WHERE id=$2',[st,Number(req.body.appointmentId)]);res.json({ok:true})});
async function apptAccess(req,id){const a=(await q('SELECT a.*,d.user_id doctor_user_id,d.name doctor_name FROM appointments a JOIN doctor_profiles d ON d.id=a.doctor_id WHERE a.id=$1',[id])).rows[0];
 if(!a)return null;if(req.user.founder||a.user_id===req.user.id||a.doctor_user_id===req.user.id)return a;return null}
app.get('/api/appointments/:id/messages',auth,async(req,res)=>{const a=await apptAccess(req,req.params.id);if(!a)return res.status(404).json({error:'Cita no encontrada'});
 const rows=(await q('SELECT m.*,u.name FROM appointment_messages m JOIN users u ON u.id=m.user_id WHERE m.appointment_id=$1 ORDER BY m.id',[a.id])).rows;
 res.json({messages:rows,appointment:apptOut(a)})});
app.post('/api/appointments/:id/messages',auth,rate(60,15),async(req,res)=>{const a=await apptAccess(req,req.params.id);if(!a)return res.status(404).json({error:'Cita no encontrada'});
 const body=String(req.body?.body||'').trim().slice(0,1000);if(!body)return res.status(400).json({error:'Escribe tu mensaje'});
 const r=await q('INSERT INTO appointment_messages(appointment_id,user_id,body) VALUES($1,$2,$3) RETURNING *',[a.id,req.user.id,body]);
 res.status(201).json({ok:true,message:r.rows[0],note:'Mensaje guardado en tu cita. Urgencias: 911.'})});
app.post('/api/appointments/:id/prescription',auth,async(req,res)=>{
 const a=await apptAccess(req,req.params.id);if(!a)return res.status(404).json({error:'Cita no encontrada'});
 if(!(req.user.founder||a.doctor_user_id===req.user.id))return res.status(403).json({error:'Solo el médico emite la receta'});
 if(a.status!=='completada')return res.status(400).json({error:'Primero marca la cita como completada'});
 const body=String(req.body?.body||'').trim().slice(0,3000);if(!body)return res.status(400).json({error:'Escribe la receta'});
 const r=await q('INSERT INTO e_prescriptions(appointment_id,user_id,doctor_id,body) VALUES($1,$2,$3,$4) RETURNING *',[a.id,a.user_id,a.doctor_id,body]);
 res.status(201).json({ok:true,prescription:r.rows[0],note:'Receta digital guardada para el paciente. No sustituye la receta oficial firmada cuando la ley la exige.'})});
app.get('/api/my-prescriptions-digital',requireActive,async(req,res)=>{
 const rows=(await q('SELECT e.*,d.name doctor_name,d.cedula FROM e_prescriptions e JOIN doctor_profiles d ON d.id=e.doctor_id WHERE e.user_id=$1 ORDER BY e.id DESC',[req.user.id])).rows;
 res.json({prescriptions:rows})});
app.post('/api/reviews',requireActive,rate(10,15),async(req,res)=>{try{
 const a=(await q('SELECT * FROM appointments WHERE id=$1 AND user_id=$2',[Number(req.body?.appointmentId),req.user.id])).rows[0];
 if(!a)return res.status(400).json({error:'Elige tu cita'});
 if(a.status!=='completada')return res.status(400).json({error:'Puedes reseñar cuando la cita esté completada'});
 const rating=Math.min(5,Math.max(1,Number(req.body?.rating)||0));if(!rating)return res.status(400).json({error:'Califica de 1 a 5 estrellas'});
 const r=await q('INSERT INTO reviews(user_id,doctor_id,appointment_id,rating,comment) VALUES($1,$2,$3,$4,$5) RETURNING *',
  [req.user.id,a.doctor_id,a.id,rating,String(req.body?.comment||'').slice(0,600)]);
 res.status(201).json({ok:true,review:r.rows[0]})}catch(e){res.status(400).json({error:'Ya reseñaste esa cita'})}});
app.post('/api/favorites/:doctorId',requireActive,async(req,res)=>{
 const ex=(await q('SELECT id FROM favorites WHERE user_id=$1 AND doctor_id=$2',[req.user.id,Number(req.params.doctorId)])).rows[0];
 if(ex){await q('DELETE FROM favorites WHERE id=$1',[ex.id]);return res.json({ok:true,favorite:false})}
 await q('INSERT INTO favorites(user_id,doctor_id) VALUES($1,$2)',[req.user.id,Number(req.params.doctorId)]);
 res.json({ok:true,favorite:true})});
app.get('/api/reminders',requireActive,async(req,res)=>{
 const rows=(await q('SELECT * FROM reminders WHERE user_id=$1 ORDER BY when_at LIMIT 100',[req.user.id])).rows;
 res.json({reminders:rows})});
app.post('/api/reminders',requireActive,rate(30,15),async(req,res)=>{
 const b=req.body||{};if(!b.title||!b.when_at)return res.status(400).json({error:'Título y fecha/hora del recordatorio'});
 const r=await q('INSERT INTO reminders(user_id,title,kind,when_at,repeat_text,note) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
  [req.user.id,String(b.title).slice(0,120),['cita','medicamento','otro'].includes(b.kind)?b.kind:'otro',String(b.when_at).slice(0,40),String(b.repeat||'').slice(0,40),String(b.note||'').slice(0,300)]);
 res.status(201).json({ok:true,reminder:r.rows[0]})});
app.put('/api/reminders/:id',requireActive,async(req,res)=>{
 await q('UPDATE reminders SET done=$1 WHERE id=$2 AND user_id=$3',[req.body?.done===true,req.params.id,req.user.id]);res.json({ok:true})});
app.delete('/api/reminders/:id',requireActive,async(req,res)=>{
 await q('DELETE FROM reminders WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);res.json({ok:true})});
app.post('/api/doctor-questions',requireActive,rate(20,15),async(req,res)=>{
 const qtext=String(req.body?.question||'').trim().slice(0,1500);if(qtext.length<10)return res.status(400).json({error:'Escribe tu pregunta completa'});
 const r=await q('INSERT INTO doctor_questions(user_id,specialty,question) VALUES($1,$2,$3) RETURNING id,status,created_at',
  [req.user.id,String(req.body?.specialty||'').slice(0,80),qtext]);
 res.status(201).json({ok:true,question:r.rows[0],note:'Pregunta enviada al médico. No es para urgencias: 911.'})});
app.get('/api/doctor-questions',requireActive,async(req,res)=>{
 const rows=req.user.founder?(await q('SELECT dq.*,u.username FROM doctor_questions dq JOIN users u ON u.id=dq.user_id ORDER BY dq.id DESC LIMIT 50')).rows
  :(await q('SELECT * FROM doctor_questions WHERE user_id=$1 ORDER BY id DESC LIMIT 30',[req.user.id])).rows;
 res.json({questions:rows})});
app.post('/api/founder/doctor-questions/answer',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
 const ans=String(req.body?.answer||'').trim().slice(0,3000);if(!ans)return res.status(400).json({error:'Escribe la respuesta'});
 await q("UPDATE doctor_questions SET answer=$1,status='respondida' WHERE id=$2",[ans,Number(req.body.questionId)]);res.json({ok:true})});


app.post('/api/support',rate(10,15),async(req,res)=>{try{const{topic,message,email}=req.body||{};if(!message||String(message).length<5||String(message).length>2000)return res.status(400).json({error:'Escribe tu mensaje de soporte'});
  let uid=null;const t=cookies(req).med_session;if(t){const r=await q('SELECT user_id FROM sessions WHERE token=$1',[t]);uid=r.rows[0]?.user_id||null}
  const r=await q('INSERT INTO support_tickets(user_id,email,topic,message) VALUES($1,$2,$3,$4) RETURNING id',[uid,(email||'').slice(0,120)||null,String(topic||'soporte').slice(0,60),String(message).slice(0,2000)]);
  res.status(201).json({ok:true,folio:'SOP-'+r.rows[0].id,note:'Recibido. Guarda tu folio. Para urgencias médicas llama al 911, no uses soporte.'})}catch{res.status(500).json({error:'Error del servidor'})}});
app.get('/api/founder/support',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});const r=await q('SELECT * FROM support_tickets ORDER BY id DESC LIMIT 50');res.json({tickets:r.rows})});
app.post('/api/checkout',auth,rate(20,15),async(req,res)=>{try{
  if(req.user.founder)return res.status(400).json({error:'Eres el fundador: acceso total gratis de por vida.'});
  const plan=PLANS[req.body?.plan]; const method=req.body?.method;
  if(!plan||!['spei','stripe'].includes(method))return res.status(400).json({error:'Elige plan y cómo pagar.'});
  const email=(req.body?.email||req.user.email||'').trim().toLowerCase();
  if(method==='stripe'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:'Escribe tu correo para activar tu pago con tarjeta.'});
  if(email)await q('UPDATE users SET email=$1 WHERE id=$2',[email,req.user.id]);
  const info=paymentInfo(); const stripeLink=plan.id==='semana'?info.stripeSemana:plan.id==='mes'?info.stripeMes:info.stripeQuincena;
  if(method==='stripe'&&!stripeLink)return res.status(503).json({error:'Pago con tarjeta aún no configurado. Usa transferencia.',payment:info});
  if(method==='spei'&&!info.clabe)return res.status(503).json({error:'Transferencia aún no configurada.',payment:info});
  const amount=method==='stripe'?plan.cardPrice:plan.price;
  const folio='DC-'+Date.now().toString(36).toUpperCase()+'-'+crypto.randomInt(1000,10000);
  await q('INSERT INTO payments(folio,user_id,email,plan,amount,method) VALUES($1,$2,$3,$4,$5,$6)',[folio,req.user.id,email||null,plan.id,amount,method]);
  res.status(201).json({ok:true,folio,code:folio,plan:plan.id,label:plan.label,days:plan.days,amount,method,concepto:CONCEPTO,clabe:method==='spei'?info.clabe:null,titular:method==='spei'?info.titular:null,stripeLink:method==='stripe'?stripeLink:null,note:method==='stripe'?'Paga con el mismo correo y tu acceso se activa solo; aquí mismo verás tu código.':`Transfiere $${amount} exactos con concepto «${CONCEPTO}» y tu acceso se activa solo en minutos; aquí mismo verás tu código.`});
}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/payments/:folio/status',auth,async(req,res)=>{
  if(req.query.sweep==='1')await sweepSpei();
  const p=(await q('SELECT * FROM payments WHERE folio=$1 AND user_id=$2',[req.params.folio,req.user.id])).rows[0];
  if(!p)return res.status(404).json({error:'Pago no encontrado'});
  const u=(await q('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];
  res.json({ok:true,folio:p.folio,code:p.folio,status:p.status,plan:p.plan,amount:p.amount,user:publicUser(u)});
});
app.post('/api/webhooks/stripe',async(req,res)=>{try{
  const secret=process.env.STRIPE_WEBHOOK_SECRET||''; if(!secret)return res.status(503).json({error:'Webhook no configurado'});
  const raw=Buffer.isBuffer(req.body)?req.body.toString('utf8'):JSON.stringify(req.body);
  const parts=Object.fromEntries(String(req.headers['stripe-signature']||'').split(',').map(kv=>kv.split('=')));
  if(!parts.t||Math.abs(Date.now()/1000-Number(parts.t))>300)return res.status(400).json({error:'Firma vencida'});
  const expected=crypto.createHmac('sha256',secret).update(`${parts.t}.${raw}`).digest('hex');
  if(!parts.v1||parts.v1.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(parts.v1),Buffer.from(expected)))return res.status(400).json({error:'Firma inválida'});
  const event=JSON.parse(raw);
  if(event.type==='checkout.session.completed'||event.type==='payment_intent.succeeded'){
    const o=event.data?.object||{}; const amount=Math.round((o.amount_total??o.amount??0)/100);
    const email=String(o.customer_email||o.customer_details?.email||'').trim().toLowerCase();
    const cand=(await q("SELECT * FROM payments WHERE status='pending' AND method='stripe' AND email=$1 AND amount=$2 ORDER BY id",[email,amount])).rows;
    if(cand.length===1)await confirmPayment(cand[0],'stripe');
  }
  res.json({ok:true});
}catch(e){res.status(500).json({error:e.message})}});
app.post('/api/cron/sweep',async(req,res)=>{
  const secret=String(req.body?.secret||req.headers['x-cron-secret']||'');
  if(!process.env.CRON_SECRET||secret!==process.env.CRON_SECRET)return res.status(403).json({error:'Sin autorización'});
  res.json({ok:true,activated:await sweepSpei()});
});
app.get('/api/founder/payments',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
  const r=await q("SELECT p.*,u.username FROM payments p JOIN users u ON u.id=p.user_id ORDER BY p.id DESC LIMIT 50");res.json({payments:r.rows})});
app.post('/api/founder/decide-payment',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});
  const p=(await q("SELECT * FROM payments WHERE id=$1 AND status='pending'",[Number(req.body?.paymentId)])).rows[0];
  if(!p)return res.status(404).json({error:'Pago no pendiente'});
  if(req.body?.approve===true)await confirmPayment(p,'manual');else await q("UPDATE payments SET status='rejected' WHERE id=$1",[p.id]);
  res.json({ok:true})});
app.get('/api/founder/stats',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});const r=await q("SELECT (SELECT COUNT(*) FROM users) users,(SELECT COUNT(*) FROM users WHERE member_until>now()) active,(SELECT COUNT(*) FROM chats) chats,(SELECT COUNT(*) FROM symptom_log) logs,(SELECT COUNT(*) FROM payments WHERE status='confirmed') paid,(SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='confirmed') revenue,(SELECT COUNT(*) FROM support_tickets WHERE status='open') support_open");res.json(r.rows[0])});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'..','public','index.html')));
const PORT=process.env.PORT||3000;
const dbReady=initDb();
if(process.env.NETLIFY_SERVER_ENTRY==='1'){
  // Netlify Server: la entrada netlify/server/index.mjs exporta la app;
  // aquí solo esperamos la BD antes de atender peticiones dinámicas.
  app.use((req,res,next)=>{dbReady.then(()=>next(),next)});
}else{
  dbReady.then(()=>{app.listen(PORT,()=>console.log('Doctor Claro en :'+PORT));setInterval(()=>sweepSpei(),60000);setTimeout(()=>sweepSpei(),5000)}).catch(e=>{console.error(e);process.exit(1)});
}
export { app };
