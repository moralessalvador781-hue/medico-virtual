// Doctor Claro — lectura directa de avisos SPEI en Gmail (mismo patrón que
// El Oráculo / Ejercicio y Nutrición). Aviso «Recibiste un SPEI» de Spin
// by OXXO; concepto exacto «doctor»; montos $27/$60/$100 según plan. Credenciales solo por entorno: GMAIL_CLIENT_ID,
// GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN. Sin ellas se apaga solo y el
// fundador confirma a mano en su panel.
const CONCEPT = "doctor";
let warnedNoCreds = false;
async function getAccessToken() {
  const clientId = process.env.GMAIL_CLIENT_ID ?? "";
  const clientSecret = process.env.GMAIL_CLIENT_SECRET ?? "";
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN ?? "";
  if (!clientId || !clientSecret || !refreshToken) {
    if (!warnedNoCreds) {
      warnedNoCreds = true;
      console.warn("[gmail] Sin credenciales GMAIL_*: revisi\xF3n autom\xE1tica de SPEI apagada.");
    }
    return null;
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token"
    })
  });
  if (!res.ok) {
    console.error(`[gmail] No se pudo renovar el token: ${res.status}`);
    return null;
  }
  const data = await res.json();
  return data.access_token ?? null;
}
function htmlToLines(html) {
  const withBreaks = html.replace(/<\/(td|tr|p|div|li|h\d)>/gi, "\n").replace(/<br[^>]*>/gi, "\n");
  const noTags = withBreaks.replace(/<[^>]+>/g, " ");
  const decoded = noTags.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)));
  return decoded.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter((line) => line.length > 0);
}
const LABELS = [
  "fecha",
  "hora",
  "qui\xE9n lo env\xEDa",
  "cuenta que lo env\xEDa",
  "n\xFAmero de cuenta spin",
  "n\xFAmero de referencia",
  "id de movimiento",
  "clave de rastreo",
  "concepto",
  "cantidad total",
  "cep (comprobante electr\xF3nico de pago)"
];
function isLabel(line) {
  return LABELS.includes(line.toLowerCase());
}
function fieldValue(lines, label) {
  const idx = lines.findIndex((l) => l.toLowerCase() === label);
  if (idx < 0) return null;
  const next = lines[idx + 1];
  if (next == null || isLabel(next)) return "";
  return next;
}
function parseAmount(raw) {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.,]/g, "").replace(/,/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function parseSpeiBody(messageId, bodyText) {
  const lines = htmlToLines(bodyText);
  const concept = fieldValue(lines, "concepto");
  const sender = fieldValue(lines, "qui\xE9n lo env\xEDa");
  if (!concept || !sender) return null;
  const amount = parseAmount(fieldValue(lines, "cantidad total"));
  if (amount === null) return null;
  return {
    messageId,
    amountMxn: amount,
    concept: concept.trim(),
    senderName: sender.trim(),
    bankReference: fieldValue(lines, "n\xFAmero de referencia") ?? "",
    trackingKey: fieldValue(lines, "clave de rastreo") ?? "",
    movementId: fieldValue(lines, "id de movimiento") ?? ""
  };
}
function decodeBodyPart(part) {
  const data = part?.body?.data;
  if (data) return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const parts = part?.parts;
  if (parts) {
    for (const p of parts) {
      const text = decodeBodyPart(p);
      if (text) return text;
    }
  }
  return "";
}
async function pollSpeiNotices(store) {
  const token = await getAccessToken();
  if (!token) return [];
  const headers = { Authorization: `Bearer ${token}` };
  const found = [];
  try {
    const q = encodeURIComponent("from:noresponder@spinbyoxxo.com.mx Recibiste un SPEI newer_than:2d");
    const listRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=20`, { headers });
    if (!listRes.ok) {
      console.error(`[gmail] Listar mensajes fall\xF3: ${listRes.status}`);
      return [];
    }
    const list = await listRes.json();
    for (const msg of list.messages ?? []) {
      if (await store.getBankNotice(msg.id)) continue;
      const getRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`,
        { headers }
      );
      if (!getRes.ok) continue;
      const full = await getRes.json();
      const bodyText = decodeBodyPart(full.payload);
      const parsed = parseSpeiBody(msg.id, bodyText);
      if (!parsed) continue;
      if (parsed.concept.toLowerCase() !== CONCEPT) continue;
      if (!(parsed.amountMxn > 0)) continue;
      await store.saveBankNotice({
        messageId: parsed.messageId,
        amountMxn: parsed.amountMxn,
        concept: parsed.concept,
        senderName: parsed.senderName,
        bankReference: parsed.bankReference,
        trackingKey: parsed.trackingKey,
        movementId: parsed.movementId
      });
      found.push(parsed);
    }
  } catch (err) {
    console.error("[gmail] Error revisando avisos SPEI:", err.message);
  }
  return found;
}
export {
  CONCEPT,
  pollSpeiNotices
};
