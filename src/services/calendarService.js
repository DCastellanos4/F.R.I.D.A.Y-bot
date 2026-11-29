/**
 * calendarService.js - Integracion exclusiva con Google Calendar API v3.
 *
 * Google Calendar es la unica fuente de verdad para consultar, crear,
 * modificar y cancelar eventos (sin almacenamiento local calendar_events.json).
 * Soporta deteccion de conflictos, huecos libres, eventos de dia completo,
 * recurrencia RRULE, multiples calendarios, invitados, ubicacion y avisos previos.
 *
 * Strict Policy: Zero Emojis.
 */
import { fetchSeguro } from './safeFetch.js';

export function getGoogleApiKey(deps = {}) {
  if (deps.apiKey !== undefined) return deps.apiKey;
  return process.env.GOOGLE_CALENDAR_API_KEY || null;
}

export function getCalendarId(deps = {}, overrideCalendarId = null) {
  return overrideCalendarId || deps.calendarId || process.env.GOOGLE_CALENDAR_ID || 'primary';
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
const MAX_OAUTH_CACHE_ENTRIES = 200;

const oauthTokenCache = new Map();

const avisosCitaEnviados = new Set();

export function resetOAuthTokenCache() {
  oauthTokenCache.clear();
}

function claveOAuthCache(clientId, refreshToken) {
  return `${clientId}::${refreshToken}`;
}

export function invalidarAccessTokenCache(deps = {}) {
  const { clientId, refreshToken } = getGoogleOAuthConfig(deps);
  if (clientId && refreshToken) {
    oauthTokenCache.delete(claveOAuthCache(clientId, refreshToken));
  }
}

export function resetAvisosCitaCache() {
  avisosCitaEnviados.clear();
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

function obtenerOffsetMadridMs(fechaYmd) {
  const probe = new Date(`${fechaYmd}T12:00:00Z`);
  if (Number.isNaN(probe.getTime())) return 3600 * 1000;
  const madridStr = probe.toLocaleString('sv-SE', { timeZone: 'Europe/Madrid' }).replace(' ', 'T') + 'Z';
  return new Date(madridStr).getTime() - probe.getTime();
}

function aMsMadrid(valor) {
  if (!valor) return NaN;
  const s = String(valor).trim().replace(' ', 'T');
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(s)) return new Date(s).getTime();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const off = obtenerOffsetMadridMs(s);
    return new Date(`${s}T09:00:00.000Z`).getTime() - off;
  }
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? `${s}:00` : s;
  const ymd = iso.slice(0, 10);
  const off = obtenerOffsetMadridMs(ymd);
  return new Date(`${iso}Z`).getTime() - off;
}

function siguienteDia(ymd) {
  const d = new Date(`${ymd}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function formatearFechaHoraMadrid(ms) {
  return new Date(ms).toLocaleTimeString('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Madrid'
  });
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

function normalizarRRule(recurrencia, rrule) {
  if (rrule && String(rrule).trim()) {
    const raw = String(rrule).trim().toUpperCase();
    return raw.startsWith('RRULE:') ? raw : `RRULE:${raw}`;
  }
  if (!recurrencia) return null;
  const mapa = {
    diario: 'RRULE:FREQ=DAILY',
    diaria: 'RRULE:FREQ=DAILY',
    semanal: 'RRULE:FREQ=WEEKLY',
    mensual: 'RRULE:FREQ=MONTHLY',
    anual: 'RRULE:FREQ=YEARLY',
    laborables: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'
  };
  const clave = String(recurrencia).trim().toLowerCase();
  if (mapa[clave]) return mapa[clave];
  if (clave.startsWith('rrule:') || clave.startsWith('freq=')) {
    const up = clave.toUpperCase();
    return up.startsWith('RRULE:') ? up : `RRULE:${up}`;
  }
  return null;
}

function normalizarInvitados(invitados) {
  if (!invitados) return undefined;
  const lista = Array.isArray(invitados)
    ? invitados
    : String(invitados).split(/[,\s;]+/);
  const emails = lista
    .map((item) => (typeof item === 'string' ? item.trim() : String(item?.email || '').trim()))
    .filter((email) => email.includes('@'));
  if (emails.length === 0) return undefined;
  return Array.from(new Set(emails)).map((email) => ({ email }));
}

function mapearEventoGoogle(e) {
  const esTodoElDia = Boolean(e.start?.date && !e.start?.dateTime);
  return {
    id: e.id,
    titulo: e.summary || '(Sin titulo)',
    inicio: e.start?.dateTime || e.start?.date,
    fin: e.end?.dateTime || e.end?.date,
    esTodoElDia,
    descripcion: e.description || null,
    ubicacion: e.location || null,
    invitados: Array.isArray(e.attendees) ? e.attendees.map((a) => a.email).filter(Boolean) : [],
    recurrencia: Array.isArray(e.recurrence) ? e.recurrence : null,
    origen: 'google_calendar'
  };
}

export async function obtenerAccessTokenValido(deps = {}) {
  const { clientId, clientSecret, refreshToken } = getGoogleOAuthConfig(deps);
  const now = obtenerAhoraMs(deps);

  if (clientId && clientSecret && refreshToken) {
    const clave = claveOAuthCache(clientId, refreshToken);
    const entrada = oauthTokenCache.get(clave);
    const cacheValido =
      entrada &&
      entrada.accessToken &&
      (now + MARGEN_EXPIRACION_MS) < entrada.expiresAt;

    if (cacheValido) {
      return entrada.accessToken;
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
          if (oauthTokenCache.size >= MAX_OAUTH_CACHE_ENTRIES) {
            const oldestKey = oauthTokenCache.keys().next().value;
            if (oldestKey !== undefined) oauthTokenCache.delete(oldestKey);
          }
          oauthTokenCache.set(clave, {
            accessToken: data.access_token,
            expiresAt: now + expiresInSec * 1000
          });
          return data.access_token;
        }
      }
    } catch {
      // Fallback a token directo si la renovacion OAuth2 falla
    }
  }

  return getGoogleAccessToken(deps);
}

async function fetchGoogleConRetry(url, fetchOptions = {}, deps = {}, tokenInicial = null) {
  const fetchFn = deps.fetchFn || fetchSeguro;
  const headersBase = { ...(fetchOptions.headers || {}) };
  if (tokenInicial) headersBase.authorization = `Bearer ${tokenInicial}`;
  let res = await fetchFn(url, { ...fetchOptions, headers: headersBase });
  if (res.status === 401) {
    const { clientId, clientSecret, refreshToken } = getGoogleOAuthConfig(deps);
    if (clientId && clientSecret && refreshToken) {
      invalidarAccessTokenCache(deps);
      const nuevoToken = await obtenerAccessTokenValido(deps);
      if (nuevoToken && nuevoToken !== tokenInicial) {
        res = await fetchFn(url, {
          ...fetchOptions,
          headers: { ...headersBase, authorization: `Bearer ${nuevoToken}` }
        });
      }
    }
  }
  return res;
}

/**
 * Lista los calendarios disponibles de la cuenta de Google conectada.
 */
export async function listarCalendarios(deps = {}) {
  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  const url = `https://www.googleapis.com/calendar/v3/users/me/calendarList${!token && apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;

  try {
    const res = await fetchGoogleConRetry(url, {}, deps, token);
    if (!res.ok) {
      return { ok: false, error: `Error al listar calendarios en Google Calendar (HTTP ${res.status}).` };
    }
    const data = await res.json();
    const calendarios = (data.items || []).map((c) => ({
      id: c.id,
      nombre: c.summary || c.id,
      principal: Boolean(c.primary),
      zonaHoraria: c.timeZone || 'Europe/Madrid',
      rolAcceso: c.accessRole || 'reader'
    }));
    return { ok: true, calendarios, fuente: 'google' };
  } catch (err) {
    return { ok: false, error: `No se pudieron listar los calendarios: ${err.message}` };
  }
}

/**
 * Consulta eventos programados en un rango de fechas en Google Calendar.
 */
export async function consultarEventos({ desde, hasta, calendarId } = {}, deps = {}) {
  const normalizarDesde = (v) => {
    if (!v) return new Date(obtenerAhoraMs(deps)).toISOString();
    const s = String(v).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const off = obtenerOffsetMadridMs(s);
      return new Date(new Date(`${s}T00:00:00.000Z`).getTime() - off).toISOString();
    }
    return new Date(aMsMadrid(s)).toISOString();
  };
  const normalizarHasta = (v) => {
    if (!v) return new Date(obtenerAhoraMs(deps) + 7 * 24 * 60 * 60 * 1000).toISOString();
    const s = String(v).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const off = obtenerOffsetMadridMs(s);
      return new Date(new Date(`${s}T23:59:59.999Z`).getTime() - off).toISOString();
    }
    return new Date(aMsMadrid(s)).toISOString();
  };
  const fDesde = normalizarDesde(desde);
  const fHasta = normalizarHasta(hasta);

  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  const calId = encodeURIComponent(getCalendarId(deps, calendarId));
  const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events?timeMin=${encodeURIComponent(fDesde)}&timeMax=${encodeURIComponent(fHasta)}&singleEvents=true&orderBy=startTime${!token && apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''}`;

  try {
    const res = await fetchGoogleConRetry(url, {}, deps, token);
    if (!res.ok) {
      return { ok: false, error: `Error al consultar Google Calendar (HTTP ${res.status}).` };
    }
    const data = await res.json();
    const items = (data.items || []).map(mapearEventoGoogle);
    return { ok: true, eventos: items, fuente: 'google' };
  } catch (err) {
    return { ok: false, error: `No se pudo conectar con Google Calendar: ${err.message}` };
  }
}

async function detectarConflictos({ inicioMs, finMs, excludeId = null, calendarId }, deps = {}) {
  if (Number.isNaN(inicioMs) || Number.isNaN(finMs) || finMs <= inicioMs) return [];
  try {
    const bus = await consultarEventos({
      desde: new Date(inicioMs - 12 * 60 * 60 * 1000).toISOString(),
      hasta: new Date(finMs + 12 * 60 * 60 * 1000).toISOString(),
      calendarId
    }, deps);
    if (!bus.ok || !Array.isArray(bus.eventos)) return [];
    return bus.eventos.filter((e) => {
      if (excludeId && e.id === excludeId) return false;
      if (e.esTodoElDia) return false;
      const eIni = new Date(e.inicio).getTime();
      const eFin = e.fin ? new Date(e.fin).getTime() : (eIni + 60 * 60 * 1000);
      if (Number.isNaN(eIni) || Number.isNaN(eFin)) return false;
      return eIni < finMs && eFin > inicioMs;
    });
  } catch {
    return [];
  }
}

/**
 * Busca huecos libres en un dia o fecha dada dentro de la franja laboral en Europe/Madrid.
 */
export async function buscarHuecosLibres({
  fecha,
  desde,
  duracionMinutos = 60,
  horaInicioLaboral = 9,
  horaFinLaboral = 20,
  calendarId
} = {}, deps = {}) {
  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  const fechaObj = fecha || desde || new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date(obtenerAhoraMs(deps)));
  const ymd = String(fechaObj).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return { ok: false, error: 'Especifica una fecha valida en formato YYYY-MM-DD.' };
  }

  const durMs = Math.max(15, Number(duracionMinutos) || 60) * 60 * 1000;
  const offset = obtenerOffsetMadridMs(ymd);
  const inicioJornadaMs = new Date(`${ymd}T${String(horaInicioLaboral).padStart(2, '0')}:00:00.000Z`).getTime() - offset;
  const finJornadaMs = new Date(`${ymd}T${String(horaFinLaboral).padStart(2, '0')}:00:00.000Z`).getTime() - offset;

  const res = await consultarEventos({ desde: ymd, hasta: ymd, calendarId }, deps);
  if (!res.ok) return res;

  const ocupados = (res.eventos || [])
    .filter((e) => !e.esTodoElDia)
    .map((e) => ({
      ini: new Date(e.inicio).getTime(),
      fin: e.fin ? new Date(e.fin).getTime() : (new Date(e.inicio).getTime() + 60 * 60 * 1000)
    }))
    .filter((r) => !Number.isNaN(r.ini) && !Number.isNaN(r.fin) && r.fin > inicioJornadaMs && r.ini < finJornadaMs)
    .sort((a, b) => a.ini - b.ini);

  const huecos = [];
  let cursor = inicioJornadaMs;

  for (const bloque of ocupados) {
    if (bloque.ini - cursor >= durMs) {
      huecos.push({
        inicio: new Date(cursor).toISOString(),
        fin: new Date(bloque.ini).toISOString(),
        inicioLocal: formatearFechaHoraMadrid(cursor),
        finLocal: formatearFechaHoraMadrid(bloque.ini),
        minutosDisponibles: Math.floor((bloque.ini - cursor) / 60000)
      });
    }
    if (bloque.fin > cursor) cursor = bloque.fin;
  }

  if (finJornadaMs - cursor >= durMs) {
    huecos.push({
      inicio: new Date(cursor).toISOString(),
      fin: new Date(finJornadaMs).toISOString(),
      inicioLocal: formatearFechaHoraMadrid(cursor),
      finLocal: formatearFechaHoraMadrid(finJornadaMs),
      minutosDisponibles: Math.floor((finJornadaMs - cursor) / 60000)
    });
  }

  return { ok: true, fecha: ymd, duracionMinutos: Math.floor(durMs / 60000), huecos, fuente: 'google' };
}

/**
 * Registra un nuevo evento o cita en Google Calendar.
 */
export async function crearEvento({
  titulo,
  inicio,
  fin,
  descripcion,
  todoElDia = false,
  recurrencia,
  rrule,
  ubicacion,
  invitados,
  recordatorioMinutos = 30,
  calendarId,
  ignorarConflictos = false
} = {}, deps = {}) {
  const t = String(titulo || '').trim();
  if (!t) return { ok: false, error: 'Especifica el titulo del evento o cita.' };
  if (!inicio) return { ok: false, error: 'Especifica la fecha y hora de inicio (formato ISO o YYYY-MM-DD HH:mm).' };

  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  let startObj;
  let endObj;

  if (todoElDia) {
    const fechaIni = String(inicio).trim().slice(0, 10);
    const fechaFin = fin ? siguienteDia(String(fin).trim().slice(0, 10)) : siguienteDia(fechaIni);
    startObj = { date: fechaIni };
    endObj = { date: fechaFin };
  } else {
    startObj = formatearDateTimeGoogle(inicio, 0);
    endObj = fin ? formatearDateTimeGoogle(fin, 0) : formatearDateTimeGoogle(inicio, 1);

    if (!ignorarConflictos && deps.verificarSolapes !== false) {
      const inicioMs = aMsMadrid(startObj.dateTime);
      const finMs = aMsMadrid(endObj.dateTime);
      const conflictos = await detectarConflictos({ inicioMs, finMs, calendarId }, deps);
      if (conflictos.length > 0) {
        const lista = conflictos.map((c) => `"${c.titulo}" (${formatearFechaHoraMadrid(new Date(c.inicio).getTime())})`).join(', ');
        return {
          ok: false,
          conflicto: true,
          conflictos,
          error: `Conflicto de horario detectado con: ${lista}. Elige otro hueco o indica ignorarConflictos=true.`
        };
      }
    }
  }

  const rruleNorm = normalizarRRule(recurrencia, rrule);
  const attendees = normalizarInvitados(invitados);
  const minRec = Number(recordatorioMinutos);
  const reminders = (!Number.isNaN(minRec) && minRec > 0)
    ? { useDefault: false, overrides: [{ method: 'popup', minutes: minRec }] }
    : undefined;

  const calId = encodeURIComponent(getCalendarId(deps, calendarId));
  const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events${!token && apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;

  try {
    const res = await fetchGoogleConRetry(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        summary: t,
        description: descripcion ? String(descripcion).trim() : undefined,
        location: ubicacion ? String(ubicacion).trim() : undefined,
        attendees,
        recurrence: rruleNorm ? [rruleNorm] : undefined,
        reminders,
        start: startObj,
        end: endObj
      })
    }, deps, token);
    if (!res.ok) {
      return { ok: false, error: `Google Calendar rechazo la creacion del evento (HTTP ${res.status}).` };
    }
    const data = await res.json();
    const evento = {
      id: data?.id,
      titulo: data?.summary || t,
      inicio: data?.start?.dateTime || data?.start?.date || String(inicio).trim(),
      fin: data?.end?.dateTime || data?.end?.date || (fin ? String(fin).trim() : null),
      esTodoElDia: Boolean(todoElDia || (data?.start?.date && !data?.start?.dateTime)),
      descripcion: data?.description || (descripcion ? String(descripcion).trim() : null),
      ubicacion: data?.location || (ubicacion ? String(ubicacion).trim() : null),
      invitados: Array.isArray(data?.attendees) ? data.attendees.map((a) => a.email) : (attendees ? attendees.map((a) => a.email) : []),
      recurrencia: data?.recurrence || (rruleNorm ? [rruleNorm] : null),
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
export async function modificarEvento({
  id,
  criterio,
  titulo,
  inicio,
  fin,
  descripcion,
  todoElDia,
  recurrencia,
  rrule,
  ubicacion,
  invitados,
  recordatorioMinutos,
  calendarId,
  ignorarConflictos = false
} = {}, deps = {}) {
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
    const bus = await consultarEventos({ desde, hasta, calendarId }, deps);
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

  const patchBody = {};
  if (titulo !== undefined && String(titulo).trim()) patchBody.summary = String(titulo).trim();
  if (descripcion !== undefined) patchBody.description = descripcion ? String(descripcion).trim() : undefined;
  if (ubicacion !== undefined) patchBody.location = ubicacion ? String(ubicacion).trim() : undefined;
  const attendees = normalizarInvitados(invitados);
  if (attendees) patchBody.attendees = attendees;
  const rruleNorm = normalizarRRule(recurrencia, rrule);
  if (rruleNorm) patchBody.recurrence = [rruleNorm];
  if (recordatorioMinutos !== undefined) {
    const minRec = Number(recordatorioMinutos);
    if (!Number.isNaN(minRec) && minRec > 0) {
      patchBody.reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: minRec }] };
    }
  }

  if (todoElDia && inicio) {
    const fechaIni = String(inicio).trim().slice(0, 10);
    patchBody.start = { date: fechaIni };
    patchBody.end = { date: fin ? siguienteDia(String(fin).trim().slice(0, 10)) : siguienteDia(fechaIni) };
  } else {
    if (inicio !== undefined && String(inicio).trim()) patchBody.start = formatearDateTimeGoogle(inicio, 0);
    if (fin !== undefined && fin) patchBody.end = formatearDateTimeGoogle(fin, 0);

    if (patchBody.start && !ignorarConflictos && deps.verificarSolapes !== false) {
      const inicioMs = aMsMadrid(patchBody.start.dateTime);
      const finMs = patchBody.end ? aMsMadrid(patchBody.end.dateTime) : (inicioMs + 60 * 60 * 1000);
      const conflictos = await detectarConflictos({ inicioMs, finMs, excludeId: targetId, calendarId }, deps);
      if (conflictos.length > 0) {
        const lista = conflictos.map((ev) => `"${ev.titulo}"`).join(', ');
        return {
          ok: false,
          conflicto: true,
          conflictos,
          error: `Conflicto de horario al reprogramar con: ${lista}.`
        };
      }
    }
  }

  const calId = encodeURIComponent(getCalendarId(deps, calendarId));
  const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${encodeURIComponent(targetId)}${!token && apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;

  try {
    const res = await fetchGoogleConRetry(url, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify(patchBody)
    }, deps, token);
    if (!res.ok) {
      return { ok: false, error: `Google Calendar rechazo la modificacion (HTTP ${res.status}).` };
    }
    const data = await res.json();
    const evento = {
      id: data?.id || targetId,
      titulo: data?.summary || patchBody.summary || '(Sin titulo)',
      inicio: data?.start?.dateTime || data?.start?.date || (inicio ? String(inicio).trim() : null),
      fin: data?.end?.dateTime || data?.end?.date || (fin ? String(fin).trim() : null),
      esTodoElDia: Boolean(todoElDia || (data?.start?.date && !data?.start?.dateTime)),
      descripcion: data?.description || (descripcion ? String(descripcion).trim() : null),
      ubicacion: data?.location || (ubicacion ? String(ubicacion).trim() : null),
      invitados: Array.isArray(data?.attendees) ? data.attendees.map((a) => a.email) : [],
      recurrencia: data?.recurrence || null,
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
export async function cancelarEvento({ id, criterio, titulo, calendarId } = {}, deps = {}) {
  const c = String(id || criterio || titulo || '').trim().toLowerCase();
  if (!c) return { ok: false, error: 'Especifica el ID o titulo del evento a cancelar.' };

  const apiKey = getGoogleApiKey(deps);
  const token = await obtenerAccessTokenValido(deps);
  if (!token && !apiKey && !deps.fetchFn) {
    return respuestaNoConectado();
  }

  const calId = encodeURIComponent(getCalendarId(deps, calendarId));
  const fetchFn = deps.fetchFn || fetchSeguro;

  const esHoy = /\b(hoy|todos\s+los\s+eventos(\s+de\s+hoy)?|eventos\s+de\s+hoy)\b/i.test(c);
  const matchFecha = c.match(/^\d{4}-\d{2}-\d{2}$/);
  const fechaObjetivo = esHoy
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date(obtenerAhoraMs(deps)))
    : (matchFecha ? matchFecha[0] : null);

  if (fechaObjetivo) {
    const resDia = await consultarEventos({ desde: fechaObjetivo, hasta: fechaObjetivo, calendarId }, deps);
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
        const r = await fetchGoogleConRetry(url, { method: 'DELETE' }, deps, token);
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
      const res = await fetchGoogleConRetry(url, { method: 'DELETE' }, deps, token);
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
  const bus = await consultarEventos({ desde, hasta, calendarId }, deps);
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
      const r = await fetchGoogleConRetry(url, { method: 'DELETE' }, deps, token);
      if (r.ok || r.status === 204 || r.status === 410) borrados++;
    } catch {}
  }
  return borrados > 0
    ? { ok: true, eliminados: borrados, cancelados: borrados, nota: 'Evento cancelado en Google Calendar.', fuente: 'google' }
    : { ok: false, error: 'No se pudo cancelar el evento en Google Calendar.' };
}

/**
 * Comprueba eventos proximos en Google Calendar para disparar avisos previos automaticos.
 */
export async function comprobarRecordatoriosCitas({ minutosAntes = 30, calendarId } = {}, deps = {}) {
  const ahoraMs = obtenerAhoraMs(deps);
  const hastaMs = ahoraMs + Math.max(1, Number(minutosAntes) || 30) * 60 * 1000;
  const res = await consultarEventos({
    desde: new Date(ahoraMs).toISOString(),
    hasta: new Date(hastaMs).toISOString(),
    calendarId
  }, deps);
  if (!res.ok) return res;

  const avisos = [];
  for (const ev of res.eventos || []) {
    if (ev.esTodoElDia || !ev.inicio) continue;
    const iniMs = new Date(ev.inicio).getTime();
    if (Number.isNaN(iniMs) || iniMs < ahoraMs || iniMs > hastaMs) continue;
    const clave = `${ev.id || ev.titulo}|${ev.inicio}`;
    if (avisosCitaEnviados.has(clave)) continue;
    avisosCitaEnviados.add(clave);
    const aviso = {
      ...ev,
      horaLocal: formatearFechaHoraMadrid(iniMs),
      minutosRestantes: Math.max(0, Math.round((iniMs - ahoraMs) / 60000))
    };
    avisos.push(aviso);
    if (typeof deps.onRecordatorio === 'function') {
      await deps.onRecordatorio(aviso);
    }
  }
  return { ok: true, avisos, fuente: 'google' };
}

export const eliminarEvento = cancelarEvento;
