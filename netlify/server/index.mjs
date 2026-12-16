// Entrada de Netlify Server: reutiliza la app Express de Doctor Claro
// sin listen(); Netlify sirve public/ desde su CDN y solo despierta
// este servidor para las rutas dinámicas de config.path.
process.env.NETLIFY_SERVER_ENTRY = "1";
import { createServer } from "node:http";
const { app } = await import("../../server/index.js");
export default createServer(app);
export const config = {
  path: ["/api/*", "/health", "/privacidad", "/terminos", "/consentimiento", "/farmacia-img/*", "/icon-*.png"],
  includedFiles: ["../../server/specialties.json"],
};
