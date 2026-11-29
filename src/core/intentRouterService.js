import { normalizarTexto } from '../services/memoryService.js';
import { herramientasParaIntenciones, MAPA_INTENCION_HERRAMIENTAS } from './tools.js';

/**
 * intentRouterService.js
 *
 * Clasificador de intenciones por modelo (LLM-first y respaldo del enrutador por regex).
 *
 * Pide al modelo una clasificacion acotada: una o hasta dos etiquetas de
 * intencion y una confianza entre 0 y 1.
 *
 * - Confianza alta (>= UMBRAL_CONFIANZA): se inyectan solo las herramientas
 *   de esas intenciones.
 * - Confianza baja: no se inyecta ninguna herramienta (en safetyNet) o se cae
 *   al respaldo local.
 *
 * Las clasificaciones se cachean por mensaje normalizado para no repetir la
 * llamada al modelo en mensajes identicos.
 *
 * Strict Policy: Zero Emojis.
 */

export const UMBRAL_CONFIANZA = 0.6;
const MAX_CACHE = 100;
const cacheClasificaciones = new Map();

const VENTANA_SALUD = 10;
const UMBRAL_TASA_FALLO = 0.8;
const COOLDOWN_AVISO_MS = 24 * 60 * 60 * 1000;

const STORE_NOOP = Object.freeze({ registrar() {}, leerEventos() { return []; } });

function almacenMetricas(deps = {}) {
  const store = deps.metricasClasificador;
  if (store && typeof store.registrar === 'function' && typeof store.leerEventos === 'function') {
    return store;
  }
  return STORE_NOOP;
}

export function evaluarSaludClasificador(deps = {}) {
  const reales = almacenMetricas(deps).leerEventos().filter((e) => e.tipo === 'clasificacion' && e.resultado !== 'cache');
  const ventana = reales.slice(-VENTANA_SALUD);
  if (ventana.length < VENTANA_SALUD) return { saludable: true, muestras: ventana.length, tasaFallo: 0 };
  const fallos = ventana.filter((e) => e.resultado === 'parse_fail' || e.resultado === 'error').length;
  const tasaFallo = fallos / ventana.length;
  return { saludable: tasaFallo < UMBRAL_TASA_FALLO, muestras: ventana.length, tasaFallo };
}

export async function comprobarYAvisarSalud(deps = {}) {
  if (typeof deps.avisarSaludClasificador !== 'function') return false;
  const salud = evaluarSaludClasificador(deps);
  if (salud.saludable) return false;
  const ultimosAvisos = almacenMetricas(deps).leerEventos().filter((e) => e.tipo === 'aviso_salud');
  const ultimo = ultimosAvisos[ultimosAvisos.length - 1];
  if (ultimo && Date.now() - new Date(ultimo.ts).getTime() < COOLDOWN_AVISO_MS) return false;
  const pct = Math.round(salud.tasaFallo * 100);
  await deps.avisarSaludClasificador(
    `[D.A.V.I.S. - SALUD DEL CLASIFICADOR]\n\nEl clasificador de intenciones falla en el ${pct}% de sus ultimas ${salud.muestras} clasificaciones. Mientras tanto respondo en modo degradado (sin seleccion de herramientas por modelo); conviene revisar el proveedor del clasificador.`
  );
  almacenMetricas(deps).registrar({ tipo: 'aviso_salud', tasaFallo: salud.tasaFallo });
  return true;
}

export async function seleccionarDominiosConModelo(mensaje, dominios, deps = {}) {
  if (!Array.isArray(dominios) || dominios.length === 0) return [];
  const chatCompletion = deps.chatCompletion;
  if (typeof chatCompletion !== 'function') return [];
  try {
    const res = await chatCompletion({
      messages: [
        { role: 'system', content: `El mensaje de David toca estas areas de su asistente: ${dominios.join(', ')}. Elige como mucho DOS areas dominantes para responder bien su mensaje. Responde SOLO con las etiquetas separadas por comas, sin explicaciones ni emojis.` },
        { role: 'user', content: mensaje }
      ],
      options: { temperature: 0, num_predict: 40, num_ctx: 4096 }
    });
    const texto = (res?.message?.content || '').toLowerCase();
    const elegidos = dominios.filter((d) => new RegExp(`\\b${d.toLowerCase()}\\b`).test(texto));
    return elegidos.slice(0, 2);
  } catch (err) {
    console.error('[RouterDosNiveles] Error seleccionando dominios:', err.message);
    return [];
  }
}

const ETIQUETAS = Object.keys(MAPA_INTENCION_HERRAMIENTAS);

function leerCache(clave) {
  if (!cacheClasificaciones.has(clave)) return null;
  const valor = cacheClasificaciones.get(clave);
  cacheClasificaciones.delete(clave);
  cacheClasificaciones.set(clave, valor);
  return valor;
}

function escribirCache(clave, valor) {
  cacheClasificaciones.set(clave, valor);
  if (cacheClasificaciones.size > MAX_CACHE) {
    const primera = cacheClasificaciones.keys().next().value;
    cacheClasificaciones.delete(primera);
  }
}

export function limpiarCacheClasificaciones() {
  cacheClasificaciones.clear();
}

/**
 * Extrae { intencion, intenciones, confianza } de la respuesta del modelo con
 * tolerancia a formatos (JSON puro, JSON con markdown, multiples intenciones,
 * "etiqueta 0.8" o etiqueta suelta).
 */
export function parsearClasificacion(texto) {
  if (!texto || typeof texto !== 'string') return null;

  let candidato = null;
  const limpio = texto.replace(/```json|```/gi, '').trim();
  const matchJson = limpio.match(/\{[\s\S]*?\}/);
  if (matchJson) {
    try {
      candidato = JSON.parse(matchJson[0]);
    } catch {
      candidato = null;
    }
  }

  if (!candidato) {
    const matchTexto = limpio.match(/([a-zA-Z_]+)\s*[,:]?\s*(0(?:\.\d+)?|1(?:\.0+)?)/);
    if (matchTexto) {
      candidato = { intencion: matchTexto[1], confianza: parseFloat(matchTexto[2]) };
    }
  }

  if (!candidato) {
    const etiquetaSuelta = limpio.toLowerCase().trim();
    if (ETIQUETAS.includes(etiquetaSuelta)) {
      return { intencion: etiquetaSuelta, intenciones: [etiquetaSuelta], confianza: 0.85 };
    }
    return null;
  }

  let intenciones = [];
  if (Array.isArray(candidato.intenciones)) {
    intenciones = candidato.intenciones.map((x) => String(x || '').trim()).filter((x) => ETIQUETAS.includes(x));
  }
  const intencionPrincipal = String(candidato.intencion || candidato.intent || intenciones[0] || '').trim();
  if (intencionPrincipal && ETIQUETAS.includes(intencionPrincipal) && !intenciones.includes(intencionPrincipal)) {
    intenciones.unshift(intencionPrincipal);
  }
  if (intenciones.length === 0) return null;

  const rawConf = candidato.confianza ?? candidato.confidence;
  const confianza = rawConf === undefined || rawConf === null ? 0.85 : Number(rawConf);
  if (!isFinite(confianza) || confianza < 0 || confianza > 1) return null;

  return { intencion: intenciones[0], intenciones: intenciones.slice(0, 3), confianza };
}

export async function clasificarIntencionConModelo(mensaje, deps = {}) {
  if (!mensaje || typeof mensaje !== 'string') return null;
  const chatCompletion = deps.chatCompletion;
  if (typeof chatCompletion !== 'function') return null;

  const clave = (deps.tenantId && deps.tenantId !== 'propietario' ? String(deps.tenantId) + ':' : '') + normalizarTexto(mensaje);
  const enCache = leerCache(clave);
  if (enCache) return { ...enCache, origen: 'cache' };

  if (deps.enrutadorInferencia && typeof deps.enrutadorInferencia.clasificarIntencion === 'function') {
    try {
      const r = await deps.enrutadorInferencia.clasificarIntencion(mensaje, ETIQUETAS, { tenantId: deps.tenantId });
      if (r && r.intencion) {
        const resultado = {
          intencion: r.intencion,
          intenciones: [r.intencion],
          confianza: r.confianza,
          herramientas: r.confianza >= UMBRAL_CONFIANZA
            ? herramientasParaIntenciones([r.intencion])
            : [],
          origen: r.via === 'local_slm' ? 'local_slm' : 'modelo'
        };
        escribirCache(clave, {
          intencion: resultado.intencion,
          intenciones: resultado.intenciones,
          confianza: resultado.confianza,
          herramientas: resultado.herramientas
        });
        almacenMetricas(deps).registrar({
          tipo: 'clasificacion',
          resultado: r.confianza >= UMBRAL_CONFIANZA ? 'ok' : 'baja_confianza',
          intencion: r.intencion,
          confianza: r.confianza,
          via: r.via || 'cloud'
        });
        return resultado;
      }
      almacenMetricas(deps).registrar({ tipo: 'clasificacion', resultado: 'parse_fail', via: r?.via || 'cloud' });
      return null;
    } catch (err) {
      console.error('[RouterModelo] Error del enrutador especulativo, via directa:', err.message);
    }
  }

  const promptSistema = [
    'Clasifica la intencion del mensaje de David usando 1 o hasta 2 etiquetas de esta lista:',
    ETIQUETAS.join(', ') + '.',
    'Guia rapida: calendario = Google Calendar, eventos, citas, agenda, conectar/vincular google; correo = Gmail, emails, bandeja, borradores; recordatorio = alarmas/avisos simples (NO eventos de calendario); conversacion = charla sin accion.',
    'Responde SOLO con JSON valido empezando directamente por { sin razonar ni explicar: {"intencion": "<etiqueta>", "intenciones": ["<etiqueta>"], "confianza": <0..1>}.',
    'Sin emojis, sin markdown, sin texto previo.'
  ].join(' ');

  const routerModel = deps.routerModel
    || process.env.DAVIS_ROUTER_MODEL
    || ((process.env.GROQ_API_KEY && !process.env.OPENAI_API_KEY) ? 'llama-3.1-8b-instant' : undefined);

  try {
    let res;
    try {
      res = await chatCompletion({
        ...(routerModel ? { model: routerModel } : {}),
        messages: [
          { role: 'system', content: promptSistema },
          { role: 'user', content: mensaje }
        ],
        options: { temperature: 0, num_predict: 256, max_tokens: 256, num_ctx: 4096 }
      });
    } catch (errFast) {
      if (!routerModel) throw errFast;
      res = await chatCompletion({
        messages: [
          { role: 'system', content: promptSistema },
          { role: 'user', content: mensaje }
        ],
        options: { temperature: 0, num_predict: 512, max_tokens: 512, num_ctx: 8192 }
      });
    }

    const textoClasificacion = res?.message?.content || res?.message?.reasoning || res?.raw?.choices?.[0]?.message?.reasoning || '';
    const clasificacion = parsearClasificacion(textoClasificacion);
    if (!clasificacion) {
      almacenMetricas(deps).registrar({ tipo: 'clasificacion', resultado: 'parse_fail' });
      return null;
    }

    const listaIntenciones = Array.isArray(clasificacion.intenciones) && clasificacion.intenciones.length > 0
      ? clasificacion.intenciones
      : [clasificacion.intencion];

    const resultado = {
      ...clasificacion,
      intenciones: listaIntenciones,
      herramientas: clasificacion.confianza >= UMBRAL_CONFIANZA
        ? herramientasParaIntenciones(listaIntenciones)
        : [],
      origen: 'modelo'
    };

    escribirCache(clave, {
      intencion: resultado.intencion,
      intenciones: resultado.intenciones,
      confianza: resultado.confianza,
      herramientas: resultado.herramientas
    });

    almacenMetricas(deps).registrar({
      tipo: 'clasificacion',
      resultado: clasificacion.confianza >= UMBRAL_CONFIANZA ? 'ok' : 'baja_confianza',
      intencion: clasificacion.intencion,
      confianza: clasificacion.confianza
    });

    return resultado;
  } catch (err) {
    console.error('[RouterModelo] Error clasificando intencion:', err.message);
    almacenMetricas(deps).registrar({ tipo: 'clasificacion', resultado: 'error', detalle: String(err.message || err).slice(0, 200) });
    return null;
  }
}
