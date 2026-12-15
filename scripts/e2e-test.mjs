const base=process.env.BASE||'http://localhost:3107';let ok=0,fail=0;const t=(n,c)=>{c?ok++:fail++;console.log(c?'OK':'FAIL',n)};
let cookie='';
async function req(u,m='GET',b){const r=await fetch(base+u,{method:m,headers:{'Content-Type':'application/json',cookie},body:b?JSON.stringify(b):undefined});const sc=r.headers.get('set-cookie');if(sc)cookie=sc.split(';')[0];return{r,d:await r.json().catch(()=>({}))}}
let {d}=await req('/api/farmacia');t('farmacia con imagenes de nuestra farmacia',d.items.filter(x=>x.img).length>=100);let {d:hd}=await req('/health');d=hd;t('health specialties>=40',d.ok&&d.specialties>=40);
({d}=await req('/api/content'));t('content',d.specialties.length>=40&&d.symptoms.length>=35&&d.meds.length>=18&&d.guides.length>=8&&d.redFlags.length>=8);
t('cardiologia exists',d.specialties.some(s=>s.id==='cardiologia'));t('pediatria exists',d.specialties.some(s=>s.id==='pediatria'));
let gr=await req('/api/ask','POST',{text:'Tengo fiebre y tos desde ayer'});t('invitado 1 consulta gratis sin registro',gr.r.status===200&&gr.d.guestFree===true&&!!gr.d.semaforo&&gr.d.chips.length>=3&&gr.d.paywall.precioSemana===27);
gr=await req('/api/ask','POST',{text:'Tengo tos otra vez'});t('invitado segunda bloqueada antiabuso 402',gr.r.status===402&&gr.d.paywall===true);
gr=await req('/api/ask','POST',{text:'Dolor de pecho y me falta el aire'});t('invitado urgencia rojo 911 siempre',gr.r.status===200&&gr.d.semaforo.nivel==='rojo');
({d}=await req('/api/register','POST',{username:'salvador',name:'Salvador',password:'12345678',consent:true,adult:true,founderCode:process.env.FOUNDER_CLAIM_CODE}));t('founder salvador',d.user?.founder===true);t('recovery code',!!d.recoveryCode);
({d}=await req('/api/me'));t('session persists',d.user?.username==='salvador');
({d}=await req('/api/ask','POST',{text:'Tengo dolor de pecho y me falta el aire'}));t('danger 911',d.danger&&d.answer.includes('911'));t('disclaimer',d.answer.includes('no es un diagnóstico'));
({d}=await req('/api/ask','POST',{text:'Mi hijo tiene fiebre',specialty:'pediatria'}));t('pediatria answer',d.specialty.id==='pediatria');
({d}=await req('/api/ask','POST',{text:'¿Para qué es el paracetamol?'}));t('med answer',d.answer.includes('Paracetamol'));
({d}=await req('/api/ask','POST',{text:'No tengo dolor de pecho ni me falta el aire, me duele la cabeza desde hoy intensidad 4 de 10, tengo 33 años'}));t('negacion no es urgencia',d.danger===false&&d.semaforo.nivel==='verde');t('precision y voz',!!d.precision&&!!d.spoken&&d.detected.intensity===4);
({d}=await req('/api/ask','POST',{text:'Tengo fiebre de 39.8 grados desde hoy'}));t('fiebre 39.8 rojo',d.danger===true&&d.semaforo.nivel==='rojo'&&d.detected.temp===39.8);
({d}=await req('/api/ask','POST',{text:'Me siento mal'}));t('vago precision baja pide datos',d.precision==='baja'&&d.missing.length>=2);
({d}=await req('/api/ask','POST',{text:'Tengo fiebre desde ayer, ¿puedo tomar paracetamol?'}));t('sintoma y medicamento juntos',d.answer.includes('Fiebre')&&d.answer.includes('Paracetamol'));
({d}=await req('/api/ask','POST',{text:'desde ayer, intensidad 6 de 10, tengo 33 años',symptoms:['fiebre','tos','dolor-cabeza']}));t('varios sintomas elegidos a la vez',JSON.stringify(d.detected.symptoms)===JSON.stringify(['fiebre','tos','dolor-cabeza'])&&d.answer.includes('3 síntomas')&&d.answer.includes('Tos')&&d.answer.includes('Dolor de cabeza'));t('voz nombra varios sintomas',d.spoken.includes('3 síntomas'));t('voz humana conversacional',d.spoken.startsWith('Te explico con calma.')&&d.spoken.includes('Lo que puedes hacer ahora es esto.'));
({d}=await req('/api/ask','POST',{text:'Tengo fiebre, tos, vómito y diarrea desde hoy'}));t('varios sintomas en texto libre',['fiebre','tos','vomito','diarrea'].every(id=>d.detected.symptoms.includes(id)));t('vomito+diarrea amarillo',d.semaforo.nivel==='amarillo');
({d}=await req('/api/ask','POST',{text:'No tengo fiebre ni tos, me duele la cabeza desde hoy'}));t('negados no entran, afirmado si',!d.detected.symptoms.includes('fiebre')&&!d.detected.symptoms.includes('tos')&&d.detected.symptoms.includes('dolor-cabeza'));
({d}=await req('/api/ask','POST',{symptoms:['mareo','diarrea']}));t('solo botones sin texto',d.detected.symptoms.length===2&&d.answer.includes('2 síntomas'));
await req('/api/profile','POST',{age:'33',allergies:'ninguna',conditions:'',notes:''});
({d}=await req('/api/my-meds','POST',{name:'Paracetamol',dose:'como receta',when_text:'8am'}));t('add med',!!d.id);
({d}=await req('/api/log','POST',{symptom:'fiebre',level:5,note:'ayer'}));t('log',!!d.id);
({d}=await req('/api/my'));t('my data',d.meds.length===1&&d.logs.length===1&&d.chats.length>=3);
({d}=await req('/api/founder/stats'));t('founder stats',+d.users>=1);
({d}=await req('/api/log','POST',{symptom:'fiebre, tos, mareo',level:6,note:'juntos'}));t('registrar varios sintomas a la vez',d.count===3&&d.logs.length===3);

// Pagos: usuario normal bloqueado, checkout semana/quincena, fundador confirma, vence/reactiva
let cookie2='';
async function req2(u,m='GET',b){const r=await fetch(base+u,{method:m,headers:{'Content-Type':'application/json',cookie:cookie2},body:b?JSON.stringify(b):undefined});const sc=r.headers.get('set-cookie');if(sc)cookie2=sc.split(';')[0];return{r,d:await r.json().catch(()=>({}))}}
({d}=await req2('/api/register','POST',{username:'paciente1',name:'Paciente',password:'12345678',email:'paciente1@example.com',consent:true,adult:true}));
t('paciente 1 dia gratis activo',d.user?.active===true&&d.user?.trial===true&&d.trialDays===1);t('trial vence en ~1 dia',Math.abs(new Date(d.user.trialUntil)-Date.now()-1*86400000)<120000);t('trial note precios',/1 día gratis/.test(d.trialNote)&&/\$27/.test(d.trialNote));const trialUntil=d.user.trialUntil;t('planes 27, 60 y 100',d.payment.plans.some(p=>p.price===27&&p.days===7)&&d.payment.plans.some(p=>p.price===60&&p.days===15)&&d.payment.plans.some(p=>p.price===100&&p.days===30&&p.cardPrice===108));
let rr=await req2('/api/ask','POST',{text:'Tengo tos'});t('ask gratis en prueba 200',rr.r.status===200);
rr=await req2('/api/ask','POST',{text:'Tengo dolor de pecho y me falta el aire'});t('urgencia 911 aun sin pago',rr.r.status===200&&rr.d.danger);
({d}=await req2('/api/checkout','POST',{plan:'semana',method:'spei'}));t('checkout semana 27 concepto doctor',d.amount===27&&d.concepto==='doctor'&&!!d.code);
const folioSemana=d.folio;
({d}=await req('/api/founder/payments'));const paySemana=d.payments.find(p=>p.folio===folioSemana);t('fundador ve pago',!!paySemana);
await req('/api/founder/decide-payment','POST',{paymentId:paySemana.id,approve:true});
({d}=await req2('/api/payments/'+folioSemana+'/status'));t('semana activa al pagar',d.status==='confirmed'&&d.user.active===true);t('pago en prueba suma tras trial',new Date(d.user.memberUntil)-new Date(trialUntil)>=6.9*86400000);t('ya no es trial tras pagar',d.user.trial===false);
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

// Citas, perfiles, reseñas, video, recordatorios, receta digital (sin GPS)
({d}=await req('/api/doctors','POST',{name:'Dr. Hermano Prueba',specialty:'Medicina general',cedula:'1234567',price:250,city:'Cancún',state:'Quintana Roo',bio:'Médico de la casa',services:'videoconsulta, revisión',experience:10,verified:true}));
t('perfil medico verificado fundador',d.doctor?.verified===true);const docId=d.doctor.id;
({d}=await req('/api/doctors?q=cancun'));t('buscar medicos sin gps',d.doctors.length===1&&d.doctors[0].id===docId);
const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
({d}=await req2('/api/appointments','POST',{doctorId:docId,mode:'video',date:tomorrow,time:'10:00',reason:'revisión'}));
t('cita video solicitada',!!d.appointment?.folio&&d.appointment.status==='pendiente');t('video oculto sin confirmar',!d.appointment.videoLink);
const apptId=d.appointment.id;
rr=await req2('/api/appointments','POST',{doctorId:docId,mode:'video',date:tomorrow,time:'10:00'});t('horario ocupado 409',rr.r.status===409);
({d}=await req2('/api/reminders'));t('recordatorio automatico cita',d.reminders.length>=1);
({d}=await req2('/api/reminders','POST',{title:'Tomar medicamento',kind:'medicamento',when_at:tomorrow+'T08:00',repeat:'todos los días'}));t('recordatorio medicamento',!!d.reminder?.id);
await req('/api/founder/appointments/decide','POST',{appointmentId:apptId,status:'confirmada'});
({d}=await req2('/api/appointments'));t('videoconsulta al confirmar',!!d.appointments[0].videoLink);
({d}=await req2(`/api/appointments/${apptId}/messages`,'POST',{body:'Hola doctor'}));t('chat cita',!!d.message?.id);
rr=await req2('/api/reviews','POST',{appointmentId:apptId,rating:5,comment:'Muy claro'});t('resena antes de completar bloqueada',rr.r.status===400);
await req('/api/founder/appointments/decide','POST',{appointmentId:apptId,status:'completada'});
({d}=await req(`/api/appointments/${apptId}/prescription`,'POST',{body:'Paracetamol 500 mg, 1 cada 8 horas si hay dolor. Verifica con tu medico.'}));t('receta digital',!!d.prescription?.id);
({d}=await req2('/api/my-prescriptions-digital'));t('paciente ve receta digital',d.prescriptions.length===1);
({d}=await req2('/api/reviews','POST',{appointmentId:apptId,rating:5,comment:'Muy claro'}));t('resena tras completar',d.review?.rating===5);
({d}=await req('/api/doctors'));t('rating en perfil',d.doctors[0].rating===5&&d.doctors[0].reviews===1);
({d}=await req2('/api/doctor-questions','POST',{specialty:'Medicina general',question:'Quiero una segunda opinion de mi tratamiento'}));t('pregunta escrita',!!d.question?.id);
const qid=d.question.id;await req('/api/founder/doctor-questions/answer','POST',{questionId:qid,answer:'Respuesta simple del medico.'});
({d}=await req2('/api/doctor-questions'));t('respuesta medico',d.questions[0].status==='respondida');
const homeHtml=await (await fetch(base+'/')).text();t('sin gps en pantalla',!homeHtml.includes('geolocation')&&!homeHtml.includes('Cerca de mí'));
t('pestana citas',homeHtml.includes('view-citas'));t('1 dia gratis en pantalla',homeHtml.includes('1 día gratis de acceso libre'));t('varios sintomas en pantalla',homeHtml.includes('puedes elegir varios a la vez')&&homeHtml.includes('data-sym="fiebre"')&&homeHtml.includes('toggleSymptom')&&homeHtml.includes('selectedSymptoms'));
t('dictado y voz es-MX en pantalla',homeHtml.includes('Dictar por voz')&&homeHtml.includes('Respuesta con voz humana natural')&&homeHtml.includes("r.lang='es-MX'")&&homeHtml.includes("u.lang='es-MX'"));
t('voz humana natural es-MX en pantalla',homeHtml.includes('voiceScore')&&homeHtml.includes('paulina|sabina|dalia')&&homeHtml.includes('natural|neural|premium|enhanced')&&homeHtml.includes('u.rate=urgent?0.99')&&homeHtml.includes('speechChunks')&&homeHtml.includes('nueve uno uno'));
t('formas de pago visibles CLABE y tarjeta',homeHtml.includes('💳 Formas de pago')&&homeHtml.includes('transferencia SPEI a CLABE')&&homeHtml.includes('Copiar CLABE')&&homeHtml.includes('Copiar concepto')&&homeHtml.includes('Pagar con tarjeta')&&!homeHtml.includes('<section id="pay" class="card hidden">'));
t('menu hamburguesa con iconos',homeHtml.includes('id="burgerBtn"')&&homeHtml.includes('☰')&&homeHtml.includes('id="drawer"')&&homeHtml.includes('toggleMenu')&&homeHtml.includes('menuGo')&&['🩺</span>Médico','👩‍⚕️</span>Especialidades','🤒</span>Síntomas','💊</span>Medicamentos','🚑</span>Urgencias','📅</span>Citas','🏪</span>Farmacia','📷</span>Foto a mi receta','📍</span>Médicos en México','❤️</span>Mi salud','📚</span>Guías simples','🆘</span>Soporte','📞</span>Llamar al 911'].every(x=>homeHtml.includes(x)));
t('sin barra inferior, solo hamburguesa',!homeHtml.includes('<nav>')&&!homeHtml.includes('nav{position:fixed;bottom:0')&&!homeHtml.includes("show('doctor',this)")&&homeHtml.includes('id="burgerBtn"'));

console.log(`\n${ok} ok, ${fail} fail`);process.exit(fail?1:0);
