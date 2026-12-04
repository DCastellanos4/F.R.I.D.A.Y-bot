import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  crearEvento,
  consultarEventos,
  buscarHuecosLibres,
  listarCalendarios,
  comprobarRecordatoriosCitas,
  resetAvisosCitaCache,
  resetOAuthTokenCache
} from '../../src/services/calendarService.js';
import { clasificarIntencionConModelo } from '../../src/core/intentRouterService.js';
import {
  puedeEjecutarHerramienta,
  HERRAMIENTAS_COMERCIO_CALENDARIO,
  CLASIFICACION_HERRAMIENTAS
} from '../../src/services/rbacService.js';
import { consultarFerralithEnAmbito } from '../../src/core/ferralithAgent.js';
import { enqueueAlert, drainAlerts, drainTenantAlerts } from '../../src/services/alertQueueService.js';
import { provisionarTenant } from '../../src/services/tenantProvisioningService.js';
import { abrirBaseDatos } from '../../src/adapters/outbound/persistence/sqlite/connection.js';
import { ejecutarMigraciones } from '../../src/adapters/outbound/persistence/sqlite/migraciones.js';
import { crearSqliteTenantRepository } from '../../src/adapters/outbound/persistence/sqlite/sqliteTenantRepository.js';
import { crearSqliteOAuthTokenStore, guardarRefreshTokenTenant } from '../../src/services/tenantOAuthService.js';

test('1. RBAC: herramientas de calendario habilitadas para comercios (datos_tenant)', () => {
  for (const h of HERRAMIENTAS_COMERCIO_CALENDARIO) {
    assert.ok(CLASIFICACION_HERRAMIENTAS.datos_tenant.includes(h), `${h} debe estar en datos_tenant`);
    const perm = puedeEjecutarHerramienta({
      tenantId: 'comercio_peluqueria',
      herramienta: h,
      rolDe: () => 'usuario',
      permisosDe: () => HERRAMIENTAS_COMERCIO_CALENDARIO
    });
    assert.strictEqual(perm.permitido, true);
  }
});

test('2. Ruta determinista de calendario: multi-tenant RBAC, OAuth y zona horaria Europe/Madrid', async () => {
  // Sin permiso RBAC -> denegado
  const denegado = await consultarFerralithEnAmbito('que eventos tengo hoy', [], {
    tenantId: 'comercio_sin_permiso',
    controlUso: { autorizar: () => ({ permitido: true }) },
    rolDeTenant: () => 'usuario',
    permisosDeTenant: () => []
  });
  assert.match(denegado, /Capacidad no disponible/i);

  // Con permiso RBAC y Google Calendar del tenant -> devuelve hora en Europe/Madrid (08:00Z = 09:00 CET)
  const permitido = await consultarFerralithEnAmbito('que eventos tengo hoy', [], {
    tenantId: 'comercio_barberia',
    controlUso: { autorizar: () => ({ permitido: true }) },
    rolDeTenant: () => 'usuario',
    permisosDeTenant: () => ['consultar_eventos'],
    googleCalendarToken: 'ya29_comercio_token',
    fetchFnCalendar: async () => ({
      ok: true,
      json: async () => ({
        items: [
          {
            id: 'ev_1',
            summary: 'Corte cliente',
            start: { dateTime: '2026-11-28T08:00:00Z' },
            end: { dateTime: '2026-11-28T09:00:00Z' },
            location: 'Calle Mayor 10'
          },
          {
            id: 'ev_2',
            summary: 'Festivo local',
            start: { date: '2026-11-28' },
            end: { date: '2026-11-29' }
          }
        ]
      })
    })
  });
  assert.match(permitido, /09:00: Corte cliente \(Calle Mayor 10\)/);
  assert.match(permitido, /Todo el dia: Festivo local/);
  assert.doesNotMatch(permitido, /^David,/);
});

test('3. Deteccion de conflictos de horario y huecos libres', async () => {
  const fetchConEventos = async (url, opts = {}) => {
    if (!opts.method || opts.method === 'GET') {
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              id: 'ev_ocupado',
              summary: 'Reunion equipo',
              start: { dateTime: '2026-12-10T10:00:00+01:00' },
              end: { dateTime: '2026-12-10T11:30:00+01:00' }
            }
          ]
        })
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: 'ev_nuevo',
        summary: 'Cita forzada',
        start: { dateTime: '2026-12-10T10:30:00' },
        end: { dateTime: '2026-12-10T11:00:00' }
      })
    };
  };

  const deps = { accessToken: 'ya29_test', fetchFn: fetchConEventos };

  // Solape detectado
  const resConflicto = await crearEvento({
    titulo: 'Cita solapada',
    inicio: '2026-12-10 10:30',
    fin: '2026-12-10 11:00'
  }, deps);
  assert.strictEqual(resConflicto.ok, false);
  assert.strictEqual(resConflicto.conflicto, true);
  assert.strictEqual(resConflicto.conflictos.length, 1);

  // Ignorar conflictos explicitamente
  const resForzado = await crearEvento({
    titulo: 'Cita forzada',
    inicio: '2026-12-10 10:30',
    fin: '2026-12-10 11:00',
    ignorarConflictos: true
  }, deps);
  assert.strictEqual(resForzado.ok, true);

  // Huecos libres
  const resHuecos = await buscarHuecosLibres({
    fecha: '2026-12-10',
    duracionMinutos: 60,
    horaInicioLaboral: 9,
    horaFinLaboral: 14
  }, deps);
  assert.strictEqual(resHuecos.ok, true);
  assert.strictEqual(resHuecos.huecos.length, 2);
  assert.strictEqual(resHuecos.huecos[0].inicioLocal, '09:00');
  assert.strictEqual(resHuecos.huecos[0].finLocal, '10:00');
  assert.strictEqual(resHuecos.huecos[1].inicioLocal, '11:30');
  assert.strictEqual(resHuecos.huecos[1].finLocal, '14:00');
});

test('4. Eventos de dia completo, RRULE, multiples calendarios, invitados, ubicacion y avisos', async () => {
  let payloadPost = null;
  let urlUsada = '';

  const mockFetch = async (url, opts = {}) => {
    urlUsada = url;
    if (url.includes('/users/me/calendarList')) {
      return {
        ok: true,
        json: async () => ({
          items: [
            { id: 'primary', summary: 'Personal', primary: true, timeZone: 'Europe/Madrid' },
            { id: 'trabajo@group.calendar.google.com', summary: 'Trabajo', primary: false }
          ]
        })
      };
    }
    if (!opts.method || opts.method === 'GET') {
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              id: 'cita_proxima',
              summary: 'Dentista',
              start: { dateTime: '2026-12-10T10:15:00Z' },
              end: { dateTime: '2026-12-10T11:00:00Z' },
              location: 'Clinica Centro'
            }
          ]
        })
      };
    }
    payloadPost = JSON.parse(opts.body);
    return {
      ok: true,
      json: async () => ({
        id: 'ev_completo',
        ...payloadPost
      })
    };
  };

  const deps = { accessToken: 'ya29_test', fetchFn: mockFetch, verificarSolapes: false };

  // Listar calendarios
  const cals = await listarCalendarios(deps);
  assert.strictEqual(cals.ok, true);
  assert.strictEqual(cals.calendarios.length, 2);

  // Dia completo + RRULE + invitados + ubicacion + calendarId secundario + recordatorio
  const creado = await crearEvento({
    titulo: 'Guardia semanal',
    inicio: '2026-12-15',
    todoElDia: true,
    recurrencia: 'semanal',
    ubicacion: 'Oficina Madrid',
    invitados: 'ana@ejemplo.com, luis@ejemplo.com',
    recordatorioMinutos: 45,
    calendarId: 'trabajo@group.calendar.google.com'
  }, deps);
  assert.strictEqual(creado.ok, true);
  assert.ok(urlUsada.includes(encodeURIComponent('trabajo@group.calendar.google.com')));
  assert.deepEqual(payloadPost.start, { date: '2026-12-15' });
  assert.deepEqual(payloadPost.end, { date: '2026-12-16' });
  assert.deepEqual(payloadPost.recurrence, ['RRULE:FREQ=WEEKLY']);
  assert.strictEqual(payloadPost.location, 'Oficina Madrid');
  assert.deepEqual(payloadPost.attendees, [{ email: 'ana@ejemplo.com' }, { email: 'luis@ejemplo.com' }]);
  assert.deepEqual(payloadPost.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 45 }] });

  // Avisos previos de citas (deduplicado)
  resetAvisosCitaCache();
  const avisosRecibidos = [];
  const r1 = await comprobarRecordatoriosCitas(
    { minutosAntes: 30 },
    { ...deps, ahora: '2026-12-10T10:00:00Z', onRecordatorio: async (ev) => avisosRecibidos.push(ev) }
  );
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(avisosRecibidos.length, 1);
  assert.strictEqual(avisosRecibidos[0].titulo, 'Dentista');

  const r2 = await comprobarRecordatoriosCitas(
    { minutosAntes: 30 },
    { ...deps, ahora: '2026-12-10T10:05:00Z', onRecordatorio: async (ev) => avisosRecibidos.push(ev) }
  );
  assert.strictEqual(r2.avisos.length, 0);
  assert.strictEqual(avisosRecibidos.length, 1);
});

test('5. Confirmacion WhatsApp OAuth: drainTenantAlerts separa avisos de comercios y propietario', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'davis-oauth-wa-'));
  const queuePath = path.join(tmpDir, 'alerts.json');

  enqueueAlert({ title: 'Google conectado', details: 'Cuenta propietario lista', priority: 'high' }, { queuePath });
  enqueueAlert({
    title: 'Google conectado',
    details: 'Cuenta comercio lista',
    priority: 'high',
    destinatarioJid: '34600112233@s.whatsapp.net'
  }, { queuePath, tenantId: 'comercio_1' });

  const ownerAlerts = drainAlerts({ queuePath });
  assert.strictEqual(ownerAlerts.length, 1);
  assert.strictEqual(ownerAlerts[0].details, 'Cuenta propietario lista');

  const tenantAlerts = drainTenantAlerts({ queuePath });
  assert.strictEqual(tenantAlerts.length, 1);
  assert.strictEqual(tenantAlerts[0].tenantId, 'comercio_1');
  assert.strictEqual(tenantAlerts[0].destinatarioJid, '34600112233@s.whatsapp.net');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('6. Provisioning E2E: alta de tenant recibe permisos de calendario y agenda en su Google Calendar', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'davis-prov-cal-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const db = abrirBaseDatos(dbPath);
  ejecutarMigraciones(db);
  const tenantRepo = crearSqliteTenantRepository(db);
  const oauthStore = crearSqliteOAuthTokenStore(db);
  const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  const resProv = await provisionarTenant({
    id: 'clinica_sol',
    nombre: 'Clinica Sol',
    plan: 'cliente',
    canal: 'whatsapp',
    identificador: '34699887766'
  }, {
    tenantRepository: tenantRepo,
    dataDir: tmpDir
  });
  assert.strictEqual(resProv.ok, true);
  const permisosClinica = tenantRepo.leerPermisos('clinica_sol');
  assert.ok(permisosClinica.includes('crear_evento'));
  assert.ok(permisosClinica.includes('conectar_google'));

  const g = guardarRefreshTokenTenant({
    tenantId: 'clinica_sol',
    provider: 'google_calendar',
    refreshToken: 'rt_clinica_sol'
  }, { store: oauthStore, encryptionKey: encKey });
  assert.strictEqual(g.ok, true);

  let usadoBearer = '';
  const respuesta = await consultarFerralithEnAmbito('que eventos tengo hoy', [], {
    tenantId: 'clinica_sol',
    controlUso: { autorizar: () => ({ permitido: true }) },
    rolDeTenant: (id) => tenantRepo.obtener(id)?.rol || null,
    permisosDeTenant: (id) => tenantRepo.leerPermisos(id),
    oauthTokenStore: oauthStore,
    oauthEncryptionKey: encKey,
    googleClientId: 'cid-test',
    fetchFnCalendar: async (url, opts = {}) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return { ok: true, json: async () => ({ access_token: 'at_clinica_sol', expires_in: 3600 }) };
      }
      usadoBearer = opts?.headers?.authorization || '';
      return {
        ok: true,
        json: async () => ({
          items: [{ id: 'ev_sol_1', summary: 'Limpieza dental', start: { dateTime: '2026-11-28T10:00:00+01:00' }, end: { dateTime: '2026-11-28T10:30:00+01:00' } }]
        })
      };
    }
  });
  assert.match(respuesta, /10:00: Limpieza dental/);
  assert.strictEqual(usadoBearer, 'Bearer at_clinica_sol');

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('7. Cache OAuth2 en Map por tenant y retry automatico ante 401', async () => {
  resetOAuthTokenCache();
  let tokenCallsA = 0;
  let tokenCallsB = 0;
  let calCallsA = 0;

  const mockFetch = async (url, opts = {}) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      const bodyStr = String(opts.body || '');
      if (bodyStr.includes('rt_A')) {
        tokenCallsA++;
        return { ok: true, json: async () => ({ access_token: `at_A_${tokenCallsA}`, expires_in: 3600 }) };
      }
      tokenCallsB++;
      return { ok: true, json: async () => ({ access_token: `at_B_${tokenCallsB}`, expires_in: 3600 }) };
    }
    calCallsA++;
    if (calCallsA === 3 && opts.headers?.authorization === 'Bearer at_A_1') {
      return { ok: false, status: 401, json: async () => ({}) };
    }
    return { ok: true, json: async () => ({ items: [] }) };
  };

  const depsA = { clientId: 'cid', clientSecret: 'sec', refreshToken: 'rt_A', fetchFn: mockFetch, now: 1_700_000_000_000 };
  const depsB = { clientId: 'cid', clientSecret: 'sec', refreshToken: 'rt_B', fetchFn: mockFetch, now: 1_700_000_000_000 };

  await consultarEventos({}, depsA);
  await consultarEventos({}, depsB);
  // Al volver a A, sigue cacheado (no vuelve a pedir token por culpa de B) y si da 401 renueva una vez
  await consultarEventos({}, depsA);

  assert.strictEqual(tokenCallsB, 1);
  assert.strictEqual(tokenCallsA, 2);
});

test('8. Respuesta directa sin 2a llamada de sintesis solo para tenants (no propietario)', async () => {
  const uniq = Date.now();
  let llamadasLlmTenant = 0;
  const respTenant = await consultarFerralithEnAmbito('agenda corte manana a las 10', [], {
    tenantId: `barberia_${uniq}`,
    controlUso: { autorizar: () => ({ permitido: true }) },
    rolDeTenant: () => 'usuario',
    permisosDeTenant: () => ['crear_evento', 'consultar_eventos'],
    googleCalendarToken: 'ya29_tenant',
    fetchFnCalendar: async (url, opts = {}) => {
      if (!opts.method || opts.method === 'GET') return { ok: true, json: async () => ({ items: [] }) };
      return { ok: true, json: async () => ({ id: 'ev_1', summary: `Corte ${uniq}`, start: { dateTime: '2026-11-30T10:00:00+01:00' } }) };
    },
    chatCompletion: async () => {
      llamadasLlmTenant++;
      return {
        model: 'stub',
        message: { role: 'assistant', content: '', tool_calls: [{ id: 'tc1', function: { name: 'crear_evento', arguments: { titulo: `Corte ${uniq}`, inicio: '2026-11-30 10:00' } } }] }
      };
    }
  });
  assert.strictEqual(llamadasLlmTenant, 1);
  assert.match(respTenant, /Evento registrado: "Corte/);

  // Propietario SI hace 2a llamada de sintesis
  let llamadasLlmOwner = 0;
  const respOwner = await consultarFerralithEnAmbito('agenda corte manana a las 10', [], {
    googleCalendarToken: 'ya29_owner',
    fetchFnCalendar: async (url, opts = {}) => {
      if (!opts.method || opts.method === 'GET') return { ok: true, json: async () => ({ items: [] }) };
      return { ok: true, json: async () => ({ id: 'ev_2', summary: `Corte Owner ${uniq}`, start: { dateTime: '2026-11-30T10:00:00+01:00' } }) };
    },
    chatCompletion: async () => {
      llamadasLlmOwner++;
      if (llamadasLlmOwner === 1) {
        return {
          model: 'stub',
          message: { role: 'assistant', content: '', tool_calls: [{ id: 'tc2', function: { name: 'crear_evento', arguments: { titulo: `Corte Owner ${uniq}`, inicio: '2026-11-30 10:00' } } }] }
        };
      }
      return { model: 'stub', message: { role: 'assistant', content: 'Listo David, evento anotado.' } };
    }
  });
  assert.strictEqual(llamadasLlmOwner, 2);
  assert.match(respOwner, /Listo David/);
});

test('9. Router LLM usa routerModel rapido cuando se configura', async () => {
  let modeloRecibido = null;
  const res = await clasificarIntencionConModelo('quiero agendar una cita rapida prueba cache 991', {
    routerModel: 'llama-3.1-8b-instant',
    chatCompletion: async (req) => {
      modeloRecibido = req.model;
      return { message: { content: '{"intencion":"calendario","intenciones":["calendario"],"confianza":0.95}' } };
    }
  });
  assert.strictEqual(modeloRecibido, 'llama-3.1-8b-instant');
  assert.strictEqual(res.intencion, 'calendario');
});
