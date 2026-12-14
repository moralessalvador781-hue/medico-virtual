import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SYMPTOMS, MEDS, RED_FLAGS } from './content.js';
const __dirname=path.dirname(fileURLToPath(import.meta.url));
const SPECIALTIES=JSON.parse(fs.readFileSync(path.join(__dirname,'specialties.json'),'utf8'));
const app=express(); app.use(express.json({limit:'1mb'}));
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
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INT NOT NULL,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS profiles(user_id INT PRIMARY KEY,age TEXT,allergies TEXT,conditions TEXT,notes TEXT);
  CREATE TABLE IF NOT EXISTS my_meds(id SERIAL PRIMARY KEY,user_id INT NOT NULL,name TEXT,dose TEXT,when_text TEXT,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS symptom_log(id SERIAL PRIMARY KEY,user_id INT NOT NULL,symptom TEXT,level INT,note TEXT,created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS chats(id SERIAL PRIMARY KEY,user_id INT,specialty TEXT,question TEXT,answer TEXT,created_at TIMESTAMPTZ DEFAULT now());`);
}
const q=(s,p)=>pool.query(s,p);
const hash=p=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(p,salt,32).toString('hex')};
const verify=(p,h)=>{const[salt,x]=h.split(':');return crypto.timingSafeEqual(Buffer.from(x,'hex'),crypto.scryptSync(p,salt,32))};
function cookies(req){const o={};(req.headers.cookie||'').split(';').forEach(c=>{const[k,...v]=c.trim().split('=');if(k)o[k]=decodeURIComponent(v.join('='))});return o}
async function auth(req,res,next){try{const t=cookies(req).med_session;if(!t)return res.status(401).json({error:'Entra primero'});const r=await q('SELECT u.id,u.username,u.name,u.founder FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1',[t]);if(!r.rows[0])return res.status(401).json({error:'Sesión vencida'});req.user=r.rows[0];next()}catch(e){res.status(500).json({error:e.message})}}
async function makeSession(res,uid){const t=crypto.randomBytes(32).toString('hex');await q('INSERT INTO sessions(token,user_id) VALUES($1,$2)',[t,uid]);res.setHeader('Set-Cookie',`med_session=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${90*24*3600}`)}
const norm=s=>(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
function routeSpecialty(text,chosen){
  if(chosen && SPECIALTIES.find(s=>s.id===chosen)) return SPECIALTIES.find(s=>s.id===chosen);
  const t=norm(text); let best=SPECIALTIES[0],score=0;
  for(const s of SPECIALTIES){let sc=0;for(const k of norm(s.keys+' '+s.name).split(/\s+/)) if(k.length>3&&t.includes(k))sc++; if(sc>score){score=sc;best=s}}
  return best;
}
function answerDoctor(text,chosen){
  const t=norm(text); const spec=routeSpecialty(text,chosen);
  const danger=['dolor de pecho','me falta el aire','no puedo respirar','desmay','convulsion','sangre','debilidad','habla rara','quiero morir','hacerme dano','labios morados','hinchazon de labios'];
  const isDanger=danger.some(d=>t.includes(norm(d)));
  const sym=SYMPTOMS.find(s=>norm(s.keys+' '+s.name).split(/\s+/).some(k=>k.length>3&&t.includes(k)));
  const med=MEDS.find(m=>norm(m.keys+' '+m.name).split(/\s+/).some(k=>k.length>3&&t.includes(k)));
  let parts=[];
  parts.push(`Soy tu asistente de ${spec.name} ${spec.icon}. Te lo explico simple, como para entenderlo a la primera.`);
  if(isDanger) parts.push('🚨 Esto puede ser urgencia. Llama al 911 o ve a urgencias ahora. No esperes a que se quite solo.');
  if(sym){parts.push(`Sobre ${sym.name.toLowerCase()}: ${sym.simple}`);parts.push(`En casa: ${sym.casa}`);parts.push(`Evita: ${sym.no}`);parts.push(`Cuándo urgencias: ${sym.urg}`);}
  else if(med){parts.push(`${med.name}: sirve para ${med.para}`);parts.push(med.simple);parts.push(`Cuidado: ${med.cuidado}`);}
  else {parts.push(spec.atiende);parts.push('Para orientarte mejor dime: ¿desde cuándo, qué tan fuerte del 1 al 10, y tienes fiebre, dolor, vómito o falta de aire?');}
  parts.push(`Qué llevar a tu cita: ${spec.llevar}`);
  parts.push('⚠️ No soy un médico real y esto no es un diagnóstico. No sustituye una consulta. Si empeoras, busca atención en persona.');
  return {specialty:spec,answer:parts.join('\n\n'),danger:isDanger};
}
app.get('/health',(req,res)=>res.json({ok:true,app:'medico-virtual',specialties:SPECIALTIES.length}));
app.get('/api/content',(req,res)=>res.json({specialties:SPECIALTIES,symptoms:SYMPTOMS,meds:MEDS,redFlags:RED_FLAGS}));
app.post('/api/register',async(req,res)=>{try{const{username,name,password,founderCode}=req.body;if(!username||!password||password.length<4)return res.status(400).json({error:'Usuario y contraseña de al menos 4 letras'});
  const isFounder=norm(username)==='salvador'||(founderCode&&founderCode===(process.env.FOUNDER_CLAIM_CODE||'FUNDADOR-MEDICO-9K4X7'));
  const r=await q('INSERT INTO users(username,name,pass,founder) VALUES($1,$2,$3,$4) RETURNING id,username,name,founder',[norm(username).trim(),name||username,hash(password),isFounder]);
  await makeSession(res,r.rows[0].id);res.json({user:r.rows[0]})}catch(e){res.status(400).json({error:'Ese usuario ya existe o hubo un error'})}});
app.post('/api/login',async(req,res)=>{try{const{username,password}=req.body;const r=await q('SELECT * FROM users WHERE username=$1',[norm(username).trim()]);const u=r.rows[0];if(!u||!verify(password,u.pass))return res.status(401).json({error:'Usuario o contraseña incorrectos'});await makeSession(res,u.id);res.json({user:{id:u.id,username:u.username,name:u.name,founder:u.founder}})}catch(e){res.status(500).json({error:e.message})}});
app.post('/api/logout',async(req,res)=>{const t=cookies(req).med_session;if(t)await q('DELETE FROM sessions WHERE token=$1',[t]);res.setHeader('Set-Cookie','med_session=; Path=/; Max-Age=0');res.json({ok:true})});
app.get('/api/me',auth,(req,res)=>res.json({user:req.user}));
app.post('/api/ask',async(req,res)=>{try{const{text,specialty}=req.body;if(!text)return res.status(400).json({error:'Escribe tu pregunta'});const out=answerDoctor(text,specialty);
  let uid=null;const t=cookies(req).med_session;if(t){const r=await q('SELECT user_id FROM sessions WHERE token=$1',[t]);uid=r.rows[0]?.user_id||null}
  await q('INSERT INTO chats(user_id,specialty,question,answer) VALUES($1,$2,$3,$4)',[uid,out.specialty.id,text,out.answer]);
  res.json(out)}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/my',auth,async(req,res)=>{const[profile,meds,logs,chats]=await Promise.all([
  q('SELECT * FROM profiles WHERE user_id=$1',[req.user.id]),q('SELECT * FROM my_meds WHERE user_id=$1 ORDER BY id DESC',[req.user.id]),
  q('SELECT * FROM symptom_log WHERE user_id=$1 ORDER BY id DESC LIMIT 50',[req.user.id]),q('SELECT * FROM chats WHERE user_id=$1 ORDER BY id DESC LIMIT 30',[req.user.id])]);
  res.json({user:req.user,profile:profile.rows[0]||null,meds:meds.rows,logs:logs.rows,chats:chats.rows})});
app.post('/api/profile',auth,async(req,res)=>{const{age,allergies,conditions,notes}=req.body;await q(`INSERT INTO profiles(user_id,age,allergies,conditions,notes) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id) DO UPDATE SET age=$2,allergies=$3,conditions=$4,notes=$5`,[req.user.id,age,allergies,conditions,notes]);res.json({ok:true})});
app.post('/api/my-meds',auth,async(req,res)=>{const{name,dose,when_text}=req.body;if(!name)return res.status(400).json({error:'Nombre del medicamento'});const r=await q('INSERT INTO my_meds(user_id,name,dose,when_text) VALUES($1,$2,$3,$4) RETURNING *',[req.user.id,name,dose,when_text]);res.json(r.rows[0])});
app.delete('/api/my-meds/:id',auth,async(req,res)=>{await q('DELETE FROM my_meds WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);res.json({ok:true})});
app.post('/api/log',auth,async(req,res)=>{const{symptom,level,note}=req.body;if(!symptom)return res.status(400).json({error:'Síntoma'});const r=await q('INSERT INTO symptom_log(user_id,symptom,level,note) VALUES($1,$2,$3,$4) RETURNING *',[req.user.id,symptom,level||null,note]);res.json(r.rows[0])});
app.get('/api/founder/stats',auth,async(req,res)=>{if(!req.user.founder)return res.status(403).json({error:'Solo fundador'});const r=await q('SELECT (SELECT COUNT(*) FROM users) users,(SELECT COUNT(*) FROM chats) chats,(SELECT COUNT(*) FROM symptom_log) logs');res.json(r.rows[0])});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'..','public','index.html')));
const PORT=process.env.PORT||3000;
initDb().then(()=>app.listen(PORT,()=>console.log('Doctor Claro en :'+PORT))).catch(e=>{console.error(e);process.exit(1)});
