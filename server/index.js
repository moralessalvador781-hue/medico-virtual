import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SYMPTOMS, MEDS, RED_FLAGS, GUIDES, CONTENT_REVIEW } from './content.js';
import { PRIVACIDAD, TERMINOS, CONSENTIMIENTO, LEGAL_VERSION } from './legal.js';
import { pollSpeiNotices } from './gmail.js';
import { ICONS } from './icons.js';
// Doctor Claro: $27 semana, $60 cada 15 días o $100 al mes (orden Salvador
// 2026-12-14, supersede gratis). Tarjeta con comisión incluida para que a
// Salvador le quede neto: $32 / $66 / $108. Concepto SPEI «doctor».
const PLANS={semana:{id:'semana',label:'1 semana',days:7,price:27,cardPrice:32},quincena:{id:'quincena',label:'15 días',days:15,price:60,cardPrice:66},mes:{id:'mes',label:'1 mes',days:30,price:100,cardPrice:108}};
const CONCEPTO='doctor';
const __dirname=path.dirname(fileURLToPath(import.meta.url));
const SPECIALTIES=JSON.parse(fs.readFileSync(path.join(__dirname,'specialties.json'),'utf8'));
const app=express(); app.disable('x-powered-by'); app.set('trust proxy',1);
app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(),microphone=(self),geolocation=()','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"}); if(process.env.NODE_ENV==='production')res.set('Strict-Transport-Security','max-age=31536000; includeSubDomains'); next()});
const hits=new Map(); const rate=(max,mins)=>(req,res,next)=>{const k=req.ip+req.path,now=Date.now(),a=(hits.get(k)||[]).filter(t=>now-t<mins*60000); if(a.length>=max)return res.status(429).json({error:'Demasiados intentos. Espera unos minutos.'}); a.push(now);hits.set(k,a);next()};
app.use('/api/webhooks/stripe',express.raw({type:'application/json'})); app.use(express.json({limit:'256kb'}));
for(const [name,b64] of Object.entries(ICONS))app.get('/'+name,(req,res)=>{res.type('png').set('Cache-Control','public,max-age=31536000,immutable').send(Buffer.from(b64,'base64'))});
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
  CREATE TABLE IF NOT EXISTS chats(id SERIAL PRIMARY KEY,user_id INT,specialty TEXT,question TEXT,answer TEXT,created_at TIMESTAMPTZ DEFAULT now());`);
}
const q=(s,p)=>pool.query(s,p);
const hash=p=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(p,salt,32).toString('hex')};
const verify=(p,h)=>{try{const[salt,x]=String(h).split(':');const y=crypto.scryptSync(String(p||''),salt,32);return x&&Buffer.from(x,'hex').length===y.length&&crypto.timingSafeEqual(Buffer.from(x,'hex'),y)}catch{return false}};
const sha=v=>crypto.createHash('sha256').update(String(v)).digest('hex');
function cookies(req){const o={};(req.headers.cookie||'').split(';').forEach(c=>{const[k,...v]=c.trim().split('=');if(k)o[k]=decodeURIComponent(v.join('='))});return o}
async function auth(req,res,next){try{const t=cookies(req).med_session;if(!t)return res.status(401).json({error:'Entra primero'});const r=await q('SELECT u.id,u.username,u.name,u.founder,u.email,u.member_until FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND (s.expires_at IS NULL OR s.expires_at>now())',[t]);if(!r.rows[0])return res.status(401).json({error:'Sesión vencida'});req.user=r.rows[0];next()}catch(e){res.status(500).json({error:e.message})}}
async function makeSession(res,uid){const t=crypto.randomBytes(32).toString('hex');await q("INSERT INTO sessions(token,user_id,expires_at) VALUES($1,$2,now()+interval '90 days')",[t,uid]);res.setHeader('Set-Cookie',`med_session=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${90*24*3600}${process.env.NODE_ENV==='production'?'; Secure':''}`)}

const isActive=u=>Boolean(u&&(u.founder||(u.member_until&&new Date(u.member_until).getTime()>Date.now())));
const publicUser=u=>u?{id:u.id,username:u.username,name:u.name,founder:!!u.founder,email:u.email||null,memberUntil:u.member_until||null,active:isActive(u)}:null;
function paymentInfo(){return{plans:Object.values(PLANS),concepto:CONCEPTO,clabe:process.env.PAYMENT_CLABE||process.env.CLABE_CUENTA||null,titular:process.env.CLABE_TITULAR||null,stripeSemana:process.env.STRIPE_LINK_SEMANA||null,stripeQuincena:process.env.STRIPE_LINK_QUINCENA||process.env.STRIPE_LINK_MEMBRESIA||null,stripeMes:process.env.STRIPE_LINK_MES||null}}
async function requireActive(req,res,next){await auth(req,res,()=>{if(isActive(req.user))return next();res.status(402).json({error:'Tu acceso venció o aún no pagas. Elige $27 por semana, $60 cada 15 días o $100 al mes.',payment:paymentInfo(),user:publicUser(req.user)})})}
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
function answerDoctor(text,chosen){
  const t=norm(text); const spec=routeSpecialty(text,chosen);
  const danger=['dolor de pecho','me falta el aire','no puedo respirar','desmay','convulsion','vomito con sangre','sangrado fuerte','debilidad de un lado','habla rara','quiero morir','hacerme dano','suicid','labios morados','hinchazon de labios','no despierta','dolor muy fuerte'];
  const isDanger=danger.some(d=>t.includes(norm(d)));
  const sym=SYMPTOMS.find(s=>norm(s.keys+' '+s.name).split(/\s+/).some(k=>k.length>3&&t.includes(k)));
  const med=MEDS.find(m=>norm(m.keys+' '+m.name).split(/\s+/).some(k=>k.length>3&&t.includes(k)));
  let parts=[];
  parts.push(`Soy tu asistente de ${spec.name} ${spec.icon}. Te lo explico simple, como para entenderlo a la primera.`);
  if(isDanger) parts.push('🚨 Esto puede ser urgencia. Llama al 911 o ve a urgencias ahora. No esperes a que se quite solo. Si piensas hacerte daño: 911 o Línea de la Vida 800 911 2000 (gratis en México).');
  if(/embaraz/.test(t))parts.push('🤰 En embarazo: cualquier sangrado, dolor fuerte, vista borrosa o que el bebé se mueva menos se revisa hoy en urgencias. No tomes medicamentos nuevos sin preguntar.');
  if(/bebe|hijo|hija|nino|nina/.test(t))parts.push('🧒 En niños importa cómo se ve: si no despierta bien, no toma líquidos, respira rápido/hundido o es menor de 3 meses con fiebre, urgencias ya.');
  if(sym){parts.push(`Sobre ${sym.name.toLowerCase()}: ${sym.simple}`);parts.push(`En casa: ${sym.casa}`);parts.push(`Evita: ${sym.no}`);parts.push(`Cuándo urgencias: ${sym.urg}`);}
  else if(med){parts.push(`${med.name}: sirve para ${med.para}`);parts.push(med.simple);parts.push(`Cuidado: ${med.cuidado}`);}
  else {parts.push(spec.atiende);parts.push('Para orientarte mejor dime: ¿desde cuándo, qué tan fuerte del 1 al 10, y tienes fiebre, dolor, vómito o falta de aire?');}
  parts.push(`Qué llevar a tu cita: ${spec.llevar}`);
  parts.push('⚠️ No soy un médico real y esto no es un diagnóstico. No sustituye una consulta. Si empeoras, busca atención en persona.');
  return {specialty:spec,answer:parts.join('\n\n'),danger:isDanger};
}
app.get('/health',async(req,res)=>{let db=false;try{await q('SELECT 1');db=true}catch{}res.status(db?200:503).json({ok:db,app:'medico-virtual',db,specialties:SPECIALTIES.length,symptoms:SYMPTOMS.length,meds:MEDS.length,guides:GUIDES.length,plans:Object.values(PLANS),content:CONTENT_REVIEW,legal:LEGAL_VERSION,uptimeSec:Math.round(process.uptime())})});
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
  const r=await q('INSERT INTO users(username,name,pass,founder,email,consent_at,consent_version,recovery_hash) VALUES($1,$2,$3,$4,$5,now(),$6,$7) RETURNING id,username,name,founder,email,member_until',[un,(name||username).slice(0,80),hash(password),isFounder,em||null,LEGAL_VERSION,sha(recovery)]);
  await makeSession(res,r.rows[0].id);res.json({user:publicUser(r.rows[0]),payment:paymentInfo(),recoveryCode:recovery,recoveryNote:'Guarda tu código de recuperación en un lugar seguro: sirve para recuperar tu cuenta si olvidas tu contraseña. No se vuelve a mostrar.'})}catch(e){res.status(400).json({error:'Ese usuario ya existe o hubo un error'})}});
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
app.post('/api/ask',rate(60,15),async(req,res)=>{try{const{text,specialty}=req.body||{};if(!text||String(text).length>2000)return res.status(400).json({error:'Escribe tu pregunta'});const out=answerDoctor(text,specialty);
  let uid=null,user=null;const t=cookies(req).med_session;if(t){const r=await q('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1',[t]);user=r.rows[0]||null;uid=user?.id||null}
  if(!isActive(user)&&!out.danger)return res.status(402).json({error:'Elige tu acceso: $27 por semana, $60 cada 15 días o $100 al mes.',payment:paymentInfo(),user:publicUser(user)});
  await q('INSERT INTO chats(user_id,specialty,question,answer) VALUES($1,$2,$3,$4)',[uid,out.specialty.id,text,out.answer]);
  res.json(out)}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/my',requireActive,async(req,res)=>{const[profile,meds,logs,chats]=await Promise.all([
  q('SELECT * FROM profiles WHERE user_id=$1',[req.user.id]),q('SELECT * FROM my_meds WHERE user_id=$1 ORDER BY id DESC',[req.user.id]),
  q('SELECT * FROM symptom_log WHERE user_id=$1 ORDER BY id DESC LIMIT 50',[req.user.id]),q('SELECT * FROM chats WHERE user_id=$1 ORDER BY id DESC LIMIT 30',[req.user.id])]);
  res.json({user:req.user,profile:profile.rows[0]||null,meds:meds.rows,logs:logs.rows,chats:chats.rows})});
app.post('/api/profile',requireActive,async(req,res)=>{const{age,allergies,conditions,notes}=req.body;await q(`INSERT INTO profiles(user_id,age,allergies,conditions,notes) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id) DO UPDATE SET age=$2,allergies=$3,conditions=$4,notes=$5`,[req.user.id,age,allergies,conditions,notes]);res.json({ok:true})});
app.post('/api/my-meds',requireActive,async(req,res)=>{const{name,dose,when_text}=req.body;if(!name)return res.status(400).json({error:'Nombre del medicamento'});const r=await q('INSERT INTO my_meds(user_id,name,dose,when_text) VALUES($1,$2,$3,$4) RETURNING *',[req.user.id,name,dose,when_text]);res.json(r.rows[0])});
app.delete('/api/my-meds/:id',requireActive,async(req,res)=>{await q('DELETE FROM my_meds WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);res.json({ok:true})});
app.post('/api/log',requireActive,async(req,res)=>{const{symptom,level,note}=req.body;if(!symptom)return res.status(400).json({error:'Síntoma'});const r=await q('INSERT INTO symptom_log(user_id,symptom,level,note) VALUES($1,$2,$3,$4) RETURNING *',[req.user.id,symptom,level||null,note]);res.json(r.rows[0])});

app.get('/api/account/export',auth,async(req,res)=>{const uid=req.user.id;const[profile,meds,logs,chats,payments]=await Promise.all([q('SELECT age,allergies,conditions,notes FROM profiles WHERE user_id=$1',[uid]),q('SELECT name,dose,when_text,created_at FROM my_meds WHERE user_id=$1',[uid]),q('SELECT symptom,level,note,created_at FROM symptom_log WHERE user_id=$1 ORDER BY id',[uid]),q('SELECT specialty,question,answer,created_at FROM chats WHERE user_id=$1 ORDER BY id',[uid]),q('SELECT folio,plan,amount,method,status,created_at,confirmed_at FROM payments WHERE user_id=$1 ORDER BY id',[uid])]);
  res.set('Content-Disposition','attachment; filename="doctor-claro-mis-datos.json"');res.json({exportedAt:new Date().toISOString(),user:publicUser(req.user),profile:profile.rows[0]||null,meds:meds.rows,logs:logs.rows,chats:chats.rows,payments:payments.rows})});
app.post('/api/account/change-password',auth,rate(10,15),async(req,res)=>{const{password,newPassword}=req.body||{};if(!newPassword||newPassword.length<8)return res.status(400).json({error:'Nueva contraseña de al menos 8 letras'});
  const u=(await q('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];if(!verify(password,u.pass))return res.status(401).json({error:'Contraseña actual incorrecta'});
  await q('UPDATE users SET pass=$1 WHERE id=$2',[hash(newPassword),u.id]);await q('DELETE FROM sessions WHERE user_id=$1 AND token<>$2',[u.id,cookies(req).med_session]);res.json({ok:true})});
app.delete('/api/account',auth,rate(5,15),async(req,res)=>{const u=(await q('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];
  if(u.founder)return res.status(400).json({error:'La cuenta fundadora no se borra desde la app.'});
  if(!verify(req.body?.password,u.pass))return res.status(401).json({error:'Escribe tu contraseña para borrar tu cuenta'});
  for(const t of ['chats','symptom_log','my_meds','profiles','sessions','payments','support_tickets'])await q(`DELETE FROM ${t} WHERE user_id=$1`,[u.id]);
  await q('DELETE FROM users WHERE id=$1',[u.id]);res.setHeader('Set-Cookie','med_session=; Path=/; Max-Age=0');res.json({ok:true,note:'Tu cuenta y tu historial fueron borrados.'})});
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
initDb().then(()=>{app.listen(PORT,()=>console.log('Doctor Claro en :'+PORT));setInterval(()=>sweepSpei(),60000);setTimeout(()=>sweepSpei(),5000)}).catch(e=>{console.error(e);process.exit(1)});
