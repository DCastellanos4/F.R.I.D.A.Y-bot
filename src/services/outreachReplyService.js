import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';

export const PROMO_VIDEO_FILENAME = 'davis_promo_spotify.mp4';
export const PROMO_VIDEO_CAPTION =
  'Aquí tienes un resumen rápido en 25 segundos de cómo funciona D.A.V.I.S.\n\n' +
  'Si te encaja, David (+34 635 60 56 05) te lo deja listo en tu negocio para probarlo.';

function normalizeText(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Clasifica la respuesta de un lead en WhatsApp:
 * - isRejected: negativa explícita o baja
 * - isAutoReply: autorrespuesta automática de empresa/ausencia
 * - isInterested: interés o petición de información/demo/precio
 */
export function classifyOutreachLeadReply(textoExterno) {
  const raw = String(textoExterno || '').trim();
  const norm = normalizeText(raw);
  if (!norm) {
    return { isRejected: false, isAutoReply: false, isInterested: false };
  }

  const isRejected =
    /^\s*(?:no|no gracias|no me interesa|no nos interesa|no estamos interesados|no necesito|no necesitamos|no hace falta|no queremos|ya tenemos|por ahora no|de momento no|ahora mismo no|prefiero a mano|baja|stop|dejad de escribir|no contactar)\b/i.test(norm) &&
    norm.length < 120;

  if (isRejected) {
    return { isRejected: true, isAutoReply: false, isInterested: false };
  }

  const isAutoReply =
    /\b(?:fuera de oficina|de vacaciones|mensaje automatico|out of office|auto[- ]?reply|responderemos lo antes posible|en estos momentos no podemos atender|horario de atencion|contestaremos en breve)\b/i.test(norm);

  if (isAutoReply) {
    return { isRejected: false, isAutoReply: true, isInterested: false };
  }

  const isInterested =
    /\b(?:si|claro|vale|ok|okay|perfecto|genial|adelante|me interesa|nos interesa|estoy interesado|estoy interesada|estamos interesados|cuentame|cuentanos|dime|decidme|como funciona|que hace|precio|precios|cuanto cuesta|cuanto vale|tarifa|tarifas|info|informacion|mas detalles|detalles|demo|video|prueba|probar|mandame|enviame|puedes enviar|quiero ver|me gustaria|hablemos|llamame)\b/i.test(norm) ||
    (/\?/.test(raw) && norm.length >= 4 && norm.length < 220);

  return { isRejected: false, isAutoReply: false, isInterested };
}

/**
 * Resuelve la ruta al vídeo promocional si existe en disco.
 */
export function resolvePromoVideoPath(dataDir) {
  const candidates = [
    process.env.DAVIS_PROMO_VIDEO_PATH,
    dataDir ? path.join(dataDir, PROMO_VIDEO_FILENAME) : null,
    '/home/ubuntu/jarvis-estado/' + PROMO_VIDEO_FILENAME,
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        return p;
      }
    } catch {}
  }
  return null;
}

function ensurePromoColumn(odb, cols) {
  if (!cols.includes('promo_video_sent_at')) {
    try {
      odb.exec('ALTER TABLE leads ADD COLUMN promo_video_sent_at TEXT');
      cols.push('promo_video_sent_at');
    } catch {}
  }
}

/**
 * Procesa una respuesta entrante por WhatsApp de un lead en outreach.db.
 */
export function handleOutreachLeadReply(
  remitenteLimpio,
  textoExterno,
  {
    outreachDbPath = process.env.OUTREACH_DB_PATH || '/home/ubuntu/madrid-lead-outreach/data/outreach.db',
    dataDir = null,
  } = {}
) {
  if (!outreachDbPath || !fs.existsSync(outreachDbPath)) return null;
  let odb;
  try {
    odb = new Database(outreachDbPath);
    const cols = odb.prepare('PRAGMA table_info(leads)').all().map(c => c.name);
    ensurePromoColumn(odb, cols);

    const digits = String(remitenteLimpio || '').replace(/\D/g, '');
    const national = digits.startsWith('34') && digits.length === 11 ? digits.slice(2) : digits;
    const lead = odb.prepare(`
      SELECT id, name, city, status, promo_video_sent_at FROM leads
      WHERE phone_normalized = ? OR phone_normalized = ? OR REPLACE(REPLACE(COALESCE(phone, ''), ' ', ''), '+34', '') = ?
      LIMIT 1
    `).get(digits, '34' + national, national);
    if (!lead) return null;

    const classification = classifyOutreachLeadReply(textoExterno);
    const hasReplyCols = cols.includes('reply_snippet') && cols.includes('opted_out_at');

    if (classification.isRejected) {
      if (hasReplyCols) {
        odb.prepare(`
          UPDATE leads SET status = 'rejected', opted_out_at = COALESCE(opted_out_at, CURRENT_TIMESTAMP), opt_out_reason = 'whatsapp_rejected',
          reply_channel = 'whatsapp', reply_snippet = ?, replied_at = CURRENT_TIMESTAMP, next_followup_at = NULL, next_retry_at = NULL WHERE id = ?
        `).run(String(textoExterno).slice(0, 300), lead.id);
      } else {
        odb.prepare("UPDATE leads SET status = 'rejected' WHERE id = ?").run(lead.id);
      }
      return {
        matched: true,
        isOptOut: true,
        isRejected: true,
        isInterested: false,
        shouldSendVideo: false,
        videoPath: null,
        lead,
      };
    }

    if (hasReplyCols) {
      odb.prepare(`
        UPDATE leads SET status = 'replied', reply_channel = 'whatsapp', reply_snippet = ?,
        replied_at = CURRENT_TIMESTAMP, next_followup_at = NULL WHERE id = ?
      `).run(String(textoExterno).slice(0, 300), lead.id);
    } else {
      odb.prepare("UPDATE leads SET status = 'replied' WHERE id = ?").run(lead.id);
    }

    const videoPath = classification.isInterested && !lead.promo_video_sent_at
      ? resolvePromoVideoPath(dataDir)
      : null;

    return {
      matched: true,
      isOptOut: false,
      isRejected: false,
      isInterested: classification.isInterested,
      shouldSendVideo: Boolean(videoPath),
      videoPath,
      lead,
    };
  } catch (err) {
    console.error('[Outreach] Error comprobando lead en outreachReplyService:', err.message);
    return null;
  } finally {
    try { odb?.close(); } catch {}
  }
}

/**
 * Marca en outreach.db que ya se envió el vídeo promo al lead para evitar duplicados.
 */
export function markOutreachPromoVideoSent(
  leadId,
  { outreachDbPath = process.env.OUTREACH_DB_PATH || '/home/ubuntu/madrid-lead-outreach/data/outreach.db' } = {}
) {
  if (!leadId || !outreachDbPath || !fs.existsSync(outreachDbPath)) return false;
  let odb;
  try {
    odb = new Database(outreachDbPath);
    const cols = odb.prepare('PRAGMA table_info(leads)').all().map(c => c.name);
    ensurePromoColumn(odb, cols);
    odb.prepare('UPDATE leads SET promo_video_sent_at = COALESCE(promo_video_sent_at, CURRENT_TIMESTAMP) WHERE id = ?').run(leadId);
    return true;
  } catch (err) {
    console.error('[Outreach] Error marcando promo_video_sent_at:', err.message);
    return false;
  } finally {
    try { odb?.close(); } catch {}
  }
}
