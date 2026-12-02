/**
 * calendarHandlers.js - Manejadores de herramientas del dominio Calendario.
 *
 * Politica estricta: cero emojis en codigo, comentarios y respuestas.
 */

import {
  consultarEventos,
  crearEvento,
  modificarEvento,
  cancelarEvento,
  buscarHuecosLibres,
  listarCalendarios
} from '../../services/calendarService.js';
import { obtenerRefreshTokenTenant, generarEnlaceGoogleOAuth, estadoConexionGoogleTenant, PROVIDERS_GOOGLE } from '../../services/tenantOAuthService.js';
import { guardarFichaComercio, obtenerFichaComercio, formatearFichaParaPrompt } from '../../services/businessProfileService.js';

export function depsCalendarioDe(opciones = {}, args = {}) {
  let refreshToken = opciones.googleCalendarRefreshToken;
  if (refreshToken === undefined && opciones.tenantId) {
    refreshToken = obtenerRefreshTokenTenant(
      { tenantId: opciones.tenantId, provider: PROVIDERS_GOOGLE.calendar },
      { store: opciones.oauthTokenStore, dataDir: opciones.dataDirOAuth, encryptionKey: opciones.oauthEncryptionKey }
    ) || undefined;
  }
  return {
    apiKey: opciones.googleCalendarApiKey,
    accessToken: opciones.googleCalendarToken,
    refreshToken,
    calendarId: args.calendarId || opciones.googleCalendarId,
    fetchFn: opciones.fetchFnCalendar
  };
}

function respuestaConectarSiFalta(res, opciones = {}) {
  if (!res?.configRequired) return null;
  const tenantId = opciones.tenantId || 'propietario';
  const enlace = generarEnlaceGoogleOAuth({
    tenantId,
    servicio: 'calendar',
    baseUrl: opciones.publicUrlOAuth
  }, {
    clientId: opciones.googleClientId,
    stateSecret: opciones.oauthStateSecret || opciones.oauthEncryptionKey
  });
  if (!enlace.ok) return res.error;
  const basePublica = (opciones.publicUrlOAuth || process.env.DAVIS_PUBLIC_URL || '').replace(/\/+$/, '');
  const urlMostrar = basePublica
    ? `${basePublica}/oauth/google/start?tenantId=${encodeURIComponent(tenantId)}&servicio=calendar`
    : enlace.url;
  return `${res.error} Conectalo en 1 clic aqui:\n${urlMostrar}\n[INSTRUCCION: Incluye literalmente esa URL completa en tu respuesta al usuario.]`;
}

function formatearFechaEvento(valor, esTodoElDia = false) {
  if (!valor) return '';
  if (esTodoElDia || /^\d{4}-\d{2}-\d{2}$/.test(String(valor))) return String(valor).slice(0, 10);
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return String(valor);
  return d.toLocaleString('es-ES', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function crearManejadoresCalendario() {
  return {
    configurar_ficha_comercio: (args, opciones) => {
      const tenantId = opciones.tenantId || 'propietario';
      const res = guardarFichaComercio(tenantId, args, { store: opciones.businessProfileStore });
      if (!res.ok) return res.error;
      const resumen = formatearFichaParaPrompt(res.ficha);
      const estado = estadoConexionGoogleTenant({ tenantId }, {
        store: opciones.oauthTokenStore,
        dataDir: opciones.dataDirOAuth,
        encryptionKey: opciones.oauthEncryptionKey
      });
      if (!estado.calendar) {
        const enlace = generarEnlaceGoogleOAuth({
          tenantId,
          servicio: 'calendar',
          baseUrl: opciones.publicUrlOAuth
        }, {
          clientId: opciones.googleClientId,
          stateSecret: opciones.oauthStateSecret || opciones.oauthEncryptionKey
        });
        const basePublica = (opciones.publicUrlOAuth || process.env.DAVIS_PUBLIC_URL || '').replace(/\/+$/, '');
        const urlMostrar = basePublica
          ? `${basePublica}/oauth/google/start?tenantId=${encodeURIComponent(tenantId)}&servicio=calendar`
          : (enlace.ok ? enlace.url : '');
        const bloqueOAuth = urlMostrar
          ? `\n\nSiguiente paso: conecta tu Google Calendar en 1 clic aqui:\n${urlMostrar}\n[INSTRUCCION: Incluye literalmente esa URL completa en tu respuesta al usuario.]`
          : '';
        return `Ficha del comercio guardada correctamente:\n${resumen}${bloqueOAuth}`;
      }
      return `Ficha del comercio actualizada correctamente:\n${resumen}`;
    },
    consultar_ficha_comercio: (args, opciones) => {
      const tenantId = opciones.tenantId || 'propietario';
      const ficha = obtenerFichaComercio(tenantId, { store: opciones.businessProfileStore });
      if (!ficha || !ficha.nombreComercio) {
        return 'Todavia no hay una ficha de comercio configurada. Cuentame el nombre de tu negocio, direccion, horario y servicios para configurarla.';
      }
      return `Ficha actual del comercio:\n${formatearFichaParaPrompt(ficha)}`;
    },
    conectar_google: (args, opciones) => {
      const tenantId = opciones.tenantId || 'propietario';
      const servicio = args.servicio || 'calendar';
      const estado = estadoConexionGoogleTenant({ tenantId }, {
        store: opciones.oauthTokenStore,
        dataDir: opciones.dataDirOAuth,
        encryptionKey: opciones.oauthEncryptionKey
      });
      const res = generarEnlaceGoogleOAuth({
        tenantId,
        servicio,
        baseUrl: opciones.publicUrlOAuth
      }, {
        clientId: opciones.googleClientId,
        stateSecret: opciones.oauthStateSecret || opciones.oauthEncryptionKey
      });
      if (!res.ok) return res.error || 'No se pudo generar el enlace de conexion de Google.';
      const basePublica = (opciones.publicUrlOAuth || process.env.DAVIS_PUBLIC_URL || '').replace(/\/+$/, '');
      const urlMostrar = basePublica
        ? `${basePublica}/oauth/google/start?tenantId=${encodeURIComponent(tenantId)}&servicio=${encodeURIComponent(res.servicio)}`
        : res.url;
      const ya = servicio === 'gmail' ? estado.gmail : (servicio === 'ambos' ? (estado.calendar && estado.gmail) : estado.calendar);
      return `${ya ? 'Ya tienes Google conectado, pero puedes reautorizarlo aqui' : 'Pulsa este enlace para conectar tu Google en 1 clic'} (${res.servicio}):\n${urlMostrar}\n[INSTRUCCION: Incluye literalmente esa URL completa en tu respuesta al usuario para que pueda pulsarla.]`;
    },
    listar_calendarios: async (args, opciones) => {
      const res = await listarCalendarios(depsCalendarioDe(opciones, args));
      const msgConectar = respuestaConectarSiFalta(res, opciones);
      if (msgConectar) return msgConectar;
      if (!res.ok) return res.error || 'No se pudieron listar los calendarios.';
      if (!Array.isArray(res.calendarios) || res.calendarios.length === 0) {
        return 'No se encontraron calendarios disponibles en la cuenta.';
      }
      const lineas = res.calendarios.map((c) => `- ${c.nombre} (id: ${c.id}${c.principal ? ', principal' : ''})`);
      return `Calendarios disponibles (${res.calendarios.length}):\n${lineas.join('\n')}`;
    },
    consultar_eventos: async (args, opciones) => {
      const res = await consultarEventos(
        { desde: args.desde, hasta: args.hasta, calendarId: args.calendarId },
        depsCalendarioDe(opciones, args)
      );
      const msgConectar = respuestaConectarSiFalta(res, opciones);
      if (msgConectar) return msgConectar;
      if (!res.ok) return res.error || 'No se pudieron consultar los eventos del calendario.';
      if (!Array.isArray(res.eventos) || res.eventos.length === 0) {
        return 'No hay eventos programados en ese rango de fechas.';
      }
      const lineas = res.eventos.map((e) => {
        const ini = e.esTodoElDia ? `Todo el dia (${formatearFechaEvento(e.inicio, true)})` : formatearFechaEvento(e.inicio);
        const extras = [];
        if (e.ubicacion) extras.push(`lugar: ${e.ubicacion}`);
        if (Array.isArray(e.invitados) && e.invitados.length > 0) extras.push(`invitados: ${e.invitados.join(', ')}`);
        if (e.descripcion) extras.push(e.descripcion);
        return `- ${ini}: ${e.titulo}${extras.length > 0 ? ` (${extras.join(' | ')})` : ''}`;
      });
      return `Eventos encontrados (${res.eventos.length}):\n${lineas.join('\n')}`;
    },
    buscar_huecos_libres: async (args, opciones) => {
      const ficha = opciones.tenantId ? obtenerFichaComercio(opciones.tenantId, { store: opciones.businessProfileStore }) : null;
      const res = await buscarHuecosLibres({
        fecha: args.fecha,
        desde: args.desde,
        duracionMinutos: args.duracionMinutos,
        horaInicioLaboral: args.horaInicioLaboral ?? ficha?.horaInicioLaboral,
        horaFinLaboral: args.horaFinLaboral ?? ficha?.horaFinLaboral,
        calendarId: args.calendarId
      }, depsCalendarioDe(opciones, args));
      const msgConectar = respuestaConectarSiFalta(res, opciones);
      if (msgConectar) return msgConectar;
      if (!res.ok) return res.error || 'No se pudieron calcular los huecos libres.';
      if (!Array.isArray(res.huecos) || res.huecos.length === 0) {
        return `No hay huecos libres de al menos ${res.duracionMinutos} minutos para el ${res.fecha}.`;
      }
      const lineas = res.huecos.map((h) => `- ${h.inicioLocal} a ${h.finLocal} (${h.minutosDisponibles} min)`);
      return `Huecos libres el ${res.fecha} (minimo ${res.duracionMinutos} min):\n${lineas.join('\n')}`;
    },
    crear_evento: async (args, opciones) => {
      const esClienteFinal = typeof opciones.rolDeTenant === 'function' && opciones.rolDeTenant(opciones.tenantId) === 'cliente_final';
      const telCliente = opciones.clienteFinalTelefono ? String(opciones.clienteFinalTelefono).trim() : '';
      let tituloEvento = args.titulo;
      let descEvento = args.descripcion;
      if (esClienteFinal && telCliente) {
        if (tituloEvento && !String(tituloEvento).includes(telCliente)) {
          tituloEvento = `${tituloEvento} (${telCliente})`;
        }
        descEvento = [descEvento, `Reserva automatica WhatsApp - Telefono: ${telCliente}`].filter(Boolean).join('\n');
      }
      const res = await crearEvento({
        titulo: tituloEvento,
        inicio: args.inicio,
        fin: args.fin,
        descripcion: descEvento,
        todoElDia: args.todoElDia,
        recurrencia: args.recurrencia,
        rrule: args.rrule,
        ubicacion: args.ubicacion,
        invitados: args.invitados,
        recordatorioMinutos: args.recordatorioMinutos,
        calendarId: args.calendarId,
        ignorarConflictos: args.ignorarConflictos
      }, depsCalendarioDe(opciones, args));
      const msgConectar = respuestaConectarSiFalta(res, opciones);
      if (msgConectar) return msgConectar;
      if (!res.ok) return res.error;
      if (esClienteFinal && typeof opciones.notificarDuenoCita === 'function') {
        try {
          await opciones.notificarDuenoCita(res.evento);
        } catch { /* notificacion al dueno best-effort */ }
      }
      const detalles = [];
      if (res.evento.esTodoElDia) detalles.push('dia completo');
      if (res.evento.ubicacion) detalles.push(`ubicacion: ${res.evento.ubicacion}`);
      if (Array.isArray(res.evento.invitados) && res.evento.invitados.length > 0) detalles.push(`invitados: ${res.evento.invitados.join(', ')}`);
      if (Array.isArray(res.evento.recurrencia) && res.evento.recurrencia.length > 0) detalles.push(`recurrencia: ${res.evento.recurrencia[0]}`);
      return `Evento registrado: "${res.evento.titulo}" el ${res.evento.inicio}${res.evento.fin ? ' hasta ' + res.evento.fin : ''}${detalles.length > 0 ? ` (${detalles.join(', ')})` : ''}.`;
    },
    modificar_evento: async (args, opciones) => {
      const res = await modificarEvento({
        id: args.id,
        criterio: args.criterio,
        titulo: args.titulo,
        inicio: args.inicio,
        fin: args.fin,
        descripcion: args.descripcion,
        todoElDia: args.todoElDia,
        recurrencia: args.recurrencia,
        rrule: args.rrule,
        ubicacion: args.ubicacion,
        invitados: args.invitados,
        recordatorioMinutos: args.recordatorioMinutos,
        calendarId: args.calendarId,
        ignorarConflictos: args.ignorarConflictos
      }, depsCalendarioDe(opciones, args));
      const msgConectar = respuestaConectarSiFalta(res, opciones);
      if (msgConectar) return msgConectar;
      return !res.ok ? res.error : `Evento modificado: "${res.evento.titulo}" (inicio: ${res.evento.inicio}).`;
    },
    cancelar_evento: async (args, opciones) => {
      const res = await cancelarEvento({
        id: args.id,
        criterio: args.criterio,
        titulo: args.titulo,
        calendarId: args.calendarId
      }, depsCalendarioDe(opciones, args));
      const msgConectar = respuestaConectarSiFalta(res, opciones);
      if (msgConectar) return msgConectar;
      return !res.ok ? res.error : `Evento cancelado (${res.cancelados} evento(s) eliminado(s)).`;
    }
  };
}
