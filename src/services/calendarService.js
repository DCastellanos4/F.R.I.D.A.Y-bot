/**
 * calendarService.js - Integracion exclusiva con Google Calendar API v3.
 *
 * Google Calendar es la unica fuente de verdad para consultar, crear,
 * modificar y cancelar eventos (sin almacenamiento local calendar_events.json).
 * Si el tenant o propietario no tiene Google conectado, devuelve configRequired: true.
 *
 * Strict Policy: Zero Emojis.
 */
import { fetchSeguro } from './safeFetch.js';

export function getGoogleApiKey(deps = {}) {
  if (deps.apiKey !== undefined) return deps.apiKey;
  return process.env.GOOGLE_CALENDAR_API_KEY || null;
}

export function getCalendarId(deps = {}) {
  return deps.calendarId || process.env.GOOGLE_CALENDAR_ID || 'primary';
}

export function getGoogleAccessToken(deps = {}) {
  if (deps.accessToken !== undefined) return deps.accessToken;
  return process.env.GOOGLE_CALENDAR_ACCESS_TOKEN || process.env.GOOGLE_CALENDAR_TOKEN || null;
}

export function getGoogleOAuthConfig(deps = {}) {
  const clientId = deps.clientId !== undefined ? deps.clientId : (process.env.GOOGLE_CLIENT_ID || null);
  const clientSecret = deps.clientSecret !== undefined ? deps.clientSecret : (process.env.GOOGLE_CLIENT_SECRET || null);
  const refreshToken = deps.refreshToken !== undefined ? deps.refreshToken : (process.env.GOOGLE_REFRESH_TOKEN || null);
  return { clientId, clientSecret, refreshToken };
}

const MARGEN_EXPIRACION_MS = 60 * 1000;

let oauthTokenCache = {
  accessToken: null,
  expiresAt: 0,
  clientId: null,
  refreshToken: null
};

export function resetOAuthTokenCache() {
  oauthTokenCache = {
    accessToken: null,
    expiresAt: 0,
    clientId: null,
    refreshToken: null
  };
}

function obtenerAhoraMs(deps = {}) {
  if (typeof deps.now === 'number') return deps.now;
  if (deps.ahora !== undefined) return new Date(deps.ahora).getTime();
  return Date.now();
}

function respuestaNoConectado() {
  return {
    ok: false,
    configRequired: true,
    error: 'Google Calendar no esta conectado. Conecta tu cuenta de Google para gestionar eventos.'
  };
}

function formatearDateTimeGoogle(valor, sumarHoras = 0) {
  let s = String(valor || '').trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    s = `${s}T09:00:00`;
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) {
    s = `${s}:00`;
  }
  const tieneZona = /(?:Z|[+-]\d{2}:\d{2})$/i.test(s);
  if (sumarHoras > 0) {
    const d = new Date(tieneZona ? s : `${s}Z`);
    if (!Number.isNaN(d.getTime())) {
      d.setUTCHours(d.getUTCHours() + sumarHoras);
      const iso = d.toISOString().slice(0, 19);
      return tieneZona ? { dateTime: d.toISOString() } : { dateTime: iso, timeZone: 'Europe/Madrid' };
    }
  }
  return tieneZona ? { dateTime: s } : { dateTime: s, timeZone: 'Europe/Madrid' };
}

export async function obtenerAccessTokenValido(deps = {}) {
  const { clientId, clientSecret, refreshToken } = getGoogleOAuthConfig(deps);
  const now = obtenerAhoraMs(deps);

  if (clientId && clientSecret && refreshToken) {
    const cacheValido =
      oauthTokenCache.accessToken &&
      oauthTokenCache.clientId === clientId &&
      oauthTokenCache.refreshToken === refreshToken &&
      (now + MARGEN_EXPIRACION_MS) < oauthTokenCache.expiresAt;

    if (cacheValido) {
      return oauthTokenCache.accessToken;
    }

    const fetchFn = deps.fetchFn || fetchSeguro;
    try {
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
      }).toString();

      const res = await fetchFn('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded'
        },
        body
      });

      if (res.ok) {
        const data = await res.json();
        if (data?.access_token) {
          const expiresInSec = Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600;
          oauthTokenCache = {
            accessToken: data.access_token,
            expiresAt: now + expiresInSec * 1000,
            clientId,
            refreshToken
          };
          return oauthTokenCache.accessToken;
        }
      }
    } catch {
      // Fallback a token directo si la renovacion OAuth2 falla
    }
  }

  return getGoogleAccessToken(deps);
}

/**
 * Consulta eventos programados en un rango de fechas en Google Calendar.
 */
export async function consultarEventos({ desde, hasta } = {}, deps = {}) {
  const normalizarDesde = (v) => {
    if (!v) return new Date().toISOString();
    const s = String(v).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00.000Z` : new Date(s).toISOString();
  };
  const normalizarHasta = (v) => {
    if (!v) return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const s = String(v).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59.999Z` : new Date(s).toISOString();
  };
  const fDesde = normalizarDesde(desde);
  const fHasta = normalizarHasta(hasta);

  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  const calId = encodeURIComponent(getCalendarId(deps));
  const fetchFn = deps.fetchFn || fetchSeguro;
  const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events?timeMin=${encodeURIComponent(fDesde)}&timeMax=${encodeURIComponent(fHasta)}&singleEvents=true&orderBy=startTime${!token && apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''}`;

  try {
    const res = await fetchFn(url, {
      headers: token ? { authorization: `Bearer ${token}` } : {}
    });
    if (!res.ok) {
      return { ok: false, error: `Error al consultar Google Calendar (HTTP ${res.status}).` };
    }
    const data = await res.json();
    const items = (data.items || []).map((e) => ({
      id: e.id,
      titulo: e.summary || '(Sin titulo)',
      inicio: e.start?.dateTime || e.start?.date,
      fin: e.end?.dateTime || e.end?.date,
      descripcion: e.description || null,
      origen: 'google_calendar'
    }));
    return { ok: true, eventos: items, fuente: 'google' };
  } catch (err) {
    return { ok: false, error: `No se pudo conectar con Google Calendar: ${err.message}` };
  }
}

/**
 * Registra un nuevo evento o cita en Google Calendar.
 */
export async function crearEvento({ titulo, inicio, fin, descripcion } = {}, deps = {}) {
  const t = String(titulo || '').trim();
  if (!t) return { ok: false, error: 'Especifica el titulo del evento o cita.' };
  if (!inicio) return { ok: false, error: 'Especifica la fecha y hora de inicio (formato ISO o YYYY-MM-DD HH:mm).' };

  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  const calId = encodeURIComponent(getCalendarId(deps));
  const fetchFn = deps.fetchFn || fetchSeguro;
  const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events${!token && apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;
  const startObj = formatearDateTimeGoogle(inicio, 0);
  const endObj = fin ? formatearDateTimeGoogle(fin, 0) : formatearDateTimeGoogle(inicio, 1);

  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        summary: t,
        description: descripcion ? String(descripcion).trim() : undefined,
        start: startObj,
        end: endObj
      })
    });
    if (!res.ok) {
      return { ok: false, error: `Google Calendar rechazo la creacion del evento (HTTP ${res.status}).` };
    }
    const data = await res.json();
    const evento = {
      id: data?.id,
      titulo: data?.summary || t,
      inicio: data?.start?.dateTime || data?.start?.date || String(inicio).trim(),
      fin: data?.end?.dateTime || data?.end?.date || (fin ? String(fin).trim() : null),
      descripcion: data?.description || (descripcion ? String(descripcion).trim() : null),
      creadoEn: (deps.ahora ? new Date(deps.ahora) : new Date()).toISOString(),
      origen: 'google_calendar'
    };
    return { ok: true, evento, nota: 'Evento registrado en Google Calendar.', fuente: 'google' };
  } catch (err) {
    return { ok: false, error: `No se pudo crear el evento en Google Calendar: ${err.message}` };
  }
}

/**
 * Modifica un evento existente en Google Calendar (por ID o buscando por criterio).
 */
export async function modificarEvento({ id, criterio, titulo, inicio, fin, descripcion } = {}, deps = {}) {
  const c = String(id || criterio || titulo || '').trim().toLowerCase();
  if (!c) return { ok: false, error: 'Especifica el ID o titulo del evento a modificar.' };

  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  let targetId = id || null;
  if (!targetId) {
    const ahora = deps.ahora ? new Date(deps.ahora) : new Date();
    const desde = new Date(ahora.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const hasta = new Date(ahora.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString();
    const bus = await consultarEventos({ desde, hasta }, deps);
    if (bus.ok && Array.isArray(bus.eventos)) {
      const enc = bus.eventos.find((e) =>
        String(e.id || '').toLowerCase() === c ||
        String(e.titulo || '').toLowerCase().includes(c)
      );
      if (enc) targetId = enc.id;
    }
  }

  if (!targetId) {
    return { ok: false, error: 'No se encontro ningun evento en Google Calendar que coincida para modificar.' };
  }

  const calId = encodeURIComponent(getCalendarId(deps));
  const fetchFn = deps.fetchFn || fetchSeguro;
  const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${encodeURIComponent(targetId)}${!token && apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;
  const patchBody = {};
  if (titulo !== undefined && String(titulo).trim()) patchBody.summary = String(titulo).trim();
  if (descripcion !== undefined) patchBody.description = descripcion ? String(descripcion).trim() : undefined;
  if (inicio !== undefined && String(inicio).trim()) patchBody.start = formatearDateTimeGoogle(inicio, 0);
  if (fin !== undefined && fin) patchBody.end = formatearDateTimeGoogle(fin, 0);

  try {
    const res = await fetchFn(url, {
      method: 'PATCH',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        'content-type': 'application/json'
      },
      body: JSON.stringify(patchBody)
    });
    if (!res.ok) {
      return { ok: false, error: `Google Calendar rechazo la modificacion (HTTP ${res.status}).` };
    }
    const data = await res.json();
    const evento = {
      id: data?.id || targetId,
      titulo: data?.summary || patchBody.summary || '(Sin titulo)',
      inicio: data?.start?.dateTime || data?.start?.date || (inicio ? String(inicio).trim() : null),
      fin: data?.end?.dateTime || data?.end?.date || (fin ? String(fin).trim() : null),
      descripcion: data?.description || (descripcion ? String(descripcion).trim() : null),
      actualizadoEn: (deps.ahora ? new Date(deps.ahora) : new Date()).toISOString(),
      origen: 'google_calendar'
    };
    return { ok: true, evento, nota: 'Evento modificado en Google Calendar.', fuente: 'google' };
  } catch (err) {
    return { ok: false, error: `No se pudo modificar el evento en Google Calendar: ${err.message}` };
  }
}

/**
 * Cancela o elimina eventos en Google Calendar (por ID, titulo o dia completo).
 */
export async function cancelarEvento({ id, criterio, titulo } = {}, deps = {}) {
  const c = String(id || criterio || titulo || '').trim().toLowerCase();
  if (!c) return { ok: false, error: 'Especifica el ID o titulo del evento a cancelar.' };

  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  const calId = encodeURIComponent(getCalendarId(deps));
  const fetchFn = deps.fetchFn || fetchSeguro;

  const esHoy = /\b(hoy|todos\s+los\s+eventos(\s+de\s+hoy)?|eventos\s+de\s+hoy)\b/i.test(c);
  const matchFecha = c.match(/^\d{4}-\d{2}-\d{2}$/);
  const fechaObjetivo = esHoy
    ? (deps.ahora ? new Date(deps.ahora) : new Date()).toISOString().slice(0, 10)
    : (matchFecha ? matchFecha[0] : null);

  if (fechaObjetivo) {
    const resDia = await consultarEventos({ desde: fechaObjetivo, hasta: fechaObjetivo }, deps);
    if (!resDia.ok) return resDia;
    const lista = Array.isArray(resDia.eventos) ? resDia.eventos : [];
    if (lista.length === 0) {
      return { ok: false, error: `No habia eventos en Google Calendar para cancelar en ${fechaObjetivo}.` };
    }
    let borrados = 0;
    for (const ev of lista) {
      if (!ev.id) continue;
      try {
        const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${encodeURIComponent(ev.id)}${!token && apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;
        const r = await fetchFn(url, {
          method: 'DELETE',
          headers: token ? { authorization: `Bearer ${token}` } : {}
        });
        if (r.ok || r.status === 204 || r.status === 410) borrados++;
      } catch {}
    }
    return borrados > 0
      ? { ok: true, eliminados: borrados, cancelados: borrados, nota: `Cancelados ${borrados} evento(s) del ${fechaObjetivo} en Google Calendar.`, fuente: 'google' }
      : { ok: false, error: `No se pudieron eliminar los eventos del ${fechaObjetivo}.` };
  }

  if (id) {
    const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${encodeURIComponent(id)}${!token && apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;
    try {
      const res = await fetchFn(url, {
        method: 'DELETE',
        headers: token ? { authorization: `Bearer ${token}` } : {}
      });
      if (res.ok || res.status === 204 || res.status === 410) {
        return { ok: true, eliminados: 1, cancelados: 1, nota: 'Evento cancelado en Google Calendar.', fuente: 'google' };
      }
      return { ok: false, error: `Google Calendar rechazo la cancelacion (HTTP ${res.status}).` };
    } catch (err) {
      return { ok: false, error: `No se pudo cancelar el evento en Google Calendar: ${err.message}` };
    }
  }

  const ahora = deps.ahora ? new Date(deps.ahora) : new Date();
  const desde = new Date(ahora.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const hasta = new Date(ahora.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString();
  const bus = await consultarEventos({ desde, hasta }, deps);
  if (!bus.ok) return bus;
  const coincidentes = (bus.eventos || []).filter((e) =>
    String(e.id || '').toLowerCase() === c ||
    String(e.titulo || '').toLowerCase().includes(c)
  );
  if (coincidentes.length === 0) {
    return { ok: false, error: 'No se encontro ningun evento en Google Calendar que coincida para cancelar.' };
  }

  let borrados = 0;
  for (const ev of coincidentes) {
    try {
      const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${encodeURIComponent(ev.id)}${!token && apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;
      const r = await fetchFn(url, {
        method: 'DELETE',
        headers: token ? { authorization: `Bearer ${token}` } : {}
      });
      if (r.ok || r.status === 204 || r.status === 410) borrados++;
    } catch {}
  }
  return borrados > 0
    ? { ok: true, eliminados: borrados, cancelados: borrados, nota: 'Evento cancelado en Google Calendar.', fuente: 'google' }
    : { ok: false, error: 'No se pudo cancelar el evento en Google Calendar.' };
}

export const eliminarEvento = cancelarEvento;
