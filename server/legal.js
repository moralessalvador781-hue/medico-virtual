// Textos legales base (México). No sustituyen revisión de abogado ni de COFEPRIS.
export const LEGAL_VERSION='2026-12-14';
const page=(title,body)=>`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Doctor Claro</title><style>body{font-family:system-ui,sans-serif;max-width:820px;margin:auto;padding:20px;line-height:1.6;color:#12332b}h1{color:#0e7c66}a{color:#0e7c66}</style></head><body><p><a href="/">← Volver a Doctor Claro</a></p><h1>${title}</h1><p><small>Versión ${LEGAL_VERSION}</small></p>${body}</body></html>`;
export const PRIVACIDAD=page('Aviso de privacidad',`
<p><b>Responsable:</b> el titular de Doctor Claro (México). Contacto de privacidad: el formulario de soporte dentro de la app${process.env.SUPPORT_EMAIL?` o ${process.env.SUPPORT_EMAIL}`:''}.</p>
<h2>Qué datos guardamos</h2><ul><li>Cuenta: usuario, nombre, correo y contraseña cifrada (nunca en texto plano).</li>
<li>Datos de salud que tú escribes: perfil, alergias, enfermedades, medicamentos, síntomas y preguntas. Son datos sensibles: solo se guardan con tu consentimiento expreso al registrarte.</li>
<li>Pagos: plan, monto, folio y estado. <b>No guardamos números de tarjeta</b>; la tarjeta la procesa Stripe.</li></ul>
<h2>Para qué</h2><p>Dar el servicio, activar tu acceso al pagar, mostrar tu historial, dar soporte y cumplir la ley. <b>No vendemos tus datos. No los usamos para publicidad.</b></p>
<h2>Quién los procesa</h2><p>Render (servidor), Neon (base de datos), Stripe (tarjeta) y, si pagas por transferencia, la detección del aviso bancario por Gmail. Cada uno solo para operar el servicio.</p>
<h2>Tus derechos (ARCO)</h2><p>Puedes acceder, rectificar, cancelar y oponerte. En la app: <b>Mi salud → Mi cuenta</b> puedes descargar todos tus datos y borrar tu cuenta con todo su historial. También por soporte. Respondemos en máximo 20 días hábiles.</p>
<h2>Conservación y seguridad</h2><p>Guardamos tus datos mientras tengas cuenta. Contraseñas con scrypt y sal, sesiones con cookie HttpOnly, conexión cifrada HTTPS y límite de intentos de acceso.</p>
<h2>Menores</h2><p>El servicio es para mayores de 18 años, o menores con su madre, padre o tutor presente.</p>
<h2>Cambios</h2><p>Si cambia este aviso, se publica aquí con nueva fecha y se pide consentimiento nuevo si el cambio es importante.</p>`);
export const TERMINOS=page('Términos del servicio',`
<h2>Qué es Doctor Claro</h2><p>Una herramienta de <b>orientación e información</b> de salud explicada simple. <b>No es un médico, no diagnostica, no receta y no sustituye una consulta presencial.</b> Ningún texto ha sido validado como diagnóstico para tu caso.</p>
<h2>Urgencias</h2><p>Ante una urgencia llama al <b>911</b>. La información de urgencias es gratuita siempre, pagues o no.</p>
<h2>Precio</h2><p>$27 MXN por semana, $60 por 15 días o $100 al mes por transferencia (concepto «doctor»). Con tarjeta $32/$66/$108 con comisión incluida. Sin pago al vencer, el acceso se cancela solo; al pagar se reactiva. No hay cobro automático recurrente de nuestra parte.</p>
<h2>Reembolsos</h2><p>Si pagaste y el acceso no se activó por falla nuestra, pide por soporte la activación o el reembolso del monto pagado. Si el acceso ya se usó, se revisa caso por caso conforme a la ley.</p>
<h2>Tu cuenta</h2><p>Cuida tu contraseña y tu código de recuperación. No compartas tu cuenta. Puedes borrarla cuando quieras en Mi salud → Mi cuenta.</p>
<h2>Uso correcto</h2><p>No uses la app para emergencias, para recetar a otros, ni para subir datos de otra persona sin su permiso.</p>
<h2>Límite</h2><p>La información puede tener errores y no cubre todos los casos. Las decisiones de salud son tuyas con tu médico real. Nada en estos términos limita derechos que la ley mexicana te da como consumidor.</p>`);
export const CONSENTIMIENTO=page('Consentimiento de datos de salud',`
<p>Al registrarte aceptas expresamente que Doctor Claro guarde los datos de salud que tú escribas (perfil, alergias, medicamentos, síntomas y preguntas) solo para darte el servicio, como dice el <a href="/privacidad">aviso de privacidad</a>.</p>
<p>Puedes retirar tu consentimiento borrando tu cuenta en <b>Mi salud → Mi cuenta → Borrar mi cuenta</b>: se elimina tu historial. Sin consentimiento no podemos guardar tu historial, pero la información de urgencias y el 911 siguen visibles.</p>`);
