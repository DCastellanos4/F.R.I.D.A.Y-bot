import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PROJECT_ROOT, DATA_DIR } from './paths.js';
import { aplicarAliasEntorno } from './envCompat.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Contrato de arranque: las variables persistidas se leen de TODOS los
// ficheros existentes de esta lista (el primero que define una variable
// gana; dotenv nunca pisa variables ya presentes en el entorno del
// proceso). Asi un reinicio simple del servicio recoge la configuracion
// nueva sin exports manuales, viva donde viva el estado:
//   1. DAVIS_ENV_FILE        ruta explicita, si el despliegue la define
//   2. <DATA_DIR>/.env       estado compartido fuera de git (p.ej. jarvis-estado)
//   3. <raiz del repo>/.env  layout clasico de desarrollo
// OJO: si una variable YA existe en el entorno cacheado por pm2 con un
// valor viejo, editar el fichero no basta: hace falta `pm2 restart
// --update-env` (o delete+start). Las variables NUEVAS siempre entran.
// AISLAMIENTO DE TESTS: con NODE_ENV=test NO se carga ningun .env del
// estado ni del repo. La release de produccion enlaza <repo>/.env al estado
// compartido y dotenv lo inyectaria en los procesos de test (contaminacion
// real: DAVIS_METRICS_HOST del bridge, credenciales y otros side effects;
// fallo observado: tests que pasan en CI y fallan en el servidor). Un test
// que necesite variables usa DAVIS_ENV_FILE explicito o las fija en el
// proceso. Esto reproduce en el servidor EXACTAMENTE el entorno de CI.
const esEntornoTest = process.env.NODE_ENV === 'test';
const candidatosEnv = (esEntornoTest
  ? [process.env.DAVIS_ENV_FILE]
  : [
      process.env.DAVIS_ENV_FILE,
      path.join(DATA_DIR, '.env'),
      path.join(PROJECT_ROOT, '.env')
    ]).filter(Boolean);
const ficherosEnv = candidatosEnv.filter((p) => {
  try { return fs.existsSync(p); } catch { return false; }
});
if (ficherosEnv.length > 0) {
  dotenv.config({ path: ficherosEnv, quiet: true });
  // Los ficheros .env pueden traer nombres FERRALITH_*: alias a DAVIS_*.
  aplicarAliasEntorno();
}

const hasCloudKey = Boolean(
  process.env.OPENAI_API_KEY ||
  process.env.GROQ_API_KEY ||
  process.env.OPENROUTER_API_KEY ||
  process.env.DEEPSEEK_API_KEY
);

const defaultProvider = (process.env.LLM_PROVIDER || (process.env.GROQ_API_KEY ? 'groq' : process.env.OPENAI_API_KEY ? 'openai' : process.env.OPENROUTER_API_KEY ? 'openrouter' : process.env.DEEPSEEK_API_KEY ? 'deepseek' : 'ollama')).toLowerCase();

export const config = {
  // Identidades Telefónicas (WhatsApp Multi-Device Baileys)
  userPhone: process.env.AUTHORIZED_USER_PHONE || '34600000000',
  botPhone: process.env.BOT_PHONE || '34700000000',
  userLid: process.env.AUTHORIZED_USER_LID || '123456789012345',

  // Configuración de Proveedor de Inteligencia Artificial
  // 'ollama' (self-hosted local) | 'openai' | 'groq' | 'openrouter' | 'deepseek'
  llm: {
    provider: defaultProvider,
    // Configuración Local Ollama
    ollamaHost: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
    ollamaModel: process.env.OLLAMA_MODEL || 'jarvis',
    // Configuración Cloud API (OpenAI, Groq, OpenRouter, DeepSeek, Together, vLLM)
    apiKey: process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY || process.env.OPENROUTER_API_KEY || process.env.DEEPSEEK_API_KEY || '',
    baseUrl: process.env.OPENAI_BASE_URL || '',
    model: process.env.OPENAI_MODEL || ''
  },

  // Compatibilidad hacia atrás directa
  ollamaHost: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
  ollamaModel: process.env.OLLAMA_MODEL || 'jarvis',

  // Servidor API REST
  port: parseInt(process.env.PORT, 10) || 3000,

  // Seguridad del API REST y del webhook de GitHub (sin valores por defecto)
  apiToken: process.env.API_TOKEN || '',
  githubWebhookSecret: process.env.GITHUB_WEBHOOK_SECRET || '',

  // Monitor de Servidores y Minecraft
  minecraft: {
    host: process.env.MINECRAFT_HOST || '192.168.1.24',
    port: parseInt(process.env.MINECRAFT_PORT, 10) || 25565
  },

  // Geolocalización y Meteorología por Defecto
  weather: {
    defaultCity: process.env.DEFAULT_CITY || 'Madrid',
    defaultLat: parseFloat(process.env.DEFAULT_LAT) || 40.4168,
    defaultLon: parseFloat(process.env.DEFAULT_LON) || -3.7038
  }
};
