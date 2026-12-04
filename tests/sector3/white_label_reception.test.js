import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { abrirBaseDatos } from '../../src/adapters/outbound/persistence/sqlite/connection.js';
import { ejecutarMigraciones } from '../../src/adapters/outbound/persistence/sqlite/migraciones.js';
import { crearSqliteTenantRepository } from '../../src/adapters/outbound/persistence/sqlite/sqliteTenantRepository.js';
import {
  crearSqliteBusinessProfileStore,
  guardarFichaComercio,
  obtenerFichaComercio
} from '../../src/services/businessProfileService.js';
import { despacharHerramienta } from '../../src/core/toolDispatcher.js';
import { puedeEjecutarHerramienta } from '../../src/services/rbacService.js';
import { consultarFerralithEnAmbito } from '../../src/core/ferralithAgent.js';
import {
  sanitizarSalidaMarcaBlanca,
  resetLimitesClienteFinal
} from '../../src/core/whiteLabelReception.js';
import {
  procesarMensajeSesionComercio,
  resetSesionesComercio,
  generarSvgQr,
  renderizarPaginaQrComercio
} from '../../src/adapters/inbound/whatsapp/whatsappSessionManager.js';

test('Fase A: migracion 018, onboarding conversacional y aislamiento de fichas por tenant', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'davis-ficha-'));
  const db = abrirBaseDatos(path.join(tmpDir, 'test.db'));
  ejecutarMigraciones(db);
  const store = crearSqliteBusinessProfileStore(db);

  const resA = await despacharHerramienta('configurar_ficha_comercio', {
    nombreComercio: 'Barberia Sol',
    sector: 'barberia',
    ubicacion: 'Calle Mayor 12, Aranjuez',
    horarioTexto: 'L-V 10:00-20:00',
    horaInicioLaboral: 10,
    horaFinLaboral: 20,
    servicios: 'Corte 30min 15EUR, Barba 20min 10EUR'
  }, {
    tenantId: 'barberia_sol',
    businessProfileStore: store,
    dataDirOAuth: tmpDir,
    googleClientId: 'cid-test',
    oauthStateSecret: 'sec-test-123456789012345678901234',
    publicUrlOAuth: 'https://ejemplo.test'
  });

  assert.match(resA.texto, /Barberia Sol/);
  assert.match(resA.texto, /oauth\/google\/start\?tenantId=barberia_sol/);

  // Otro tenant no ve la ficha de Barberia Sol
  assert.strictEqual(obtenerFichaComercio('clinica_otra', { store }), null);

  const ficha = obtenerFichaComercio('barberia_sol', { store });
  assert.strictEqual(ficha.horaInicioLaboral, 10);
  assert.strictEqual(ficha.horaFinLaboral, 20);
  assert.strictEqual(ficha.servicios.length, 2);

  // consultar_ficha_comercio devuelve los datos guardados
  const resCons = await despacharHerramienta('consultar_ficha_comercio', {}, {
    tenantId: 'barberia_sol',
    businessProfileStore: store
  });
  assert.match(resCons.texto, /Calle Mayor 12, Aranjuez/);

  // buscar_huecos_libres hereda horaInicioLaboral=10 y horaFinLaboral=20 de la ficha
  const resHuecos = await despacharHerramienta('buscar_huecos_libres', {
    fecha: '2026-12-10',
    duracionMinutos: 60
  }, {
    tenantId: 'barberia_sol',
    businessProfileStore: store,
    googleCalendarToken: 'ya29_test',
    fetchFnCalendar: async () => ({ ok: true, json: async () => ({ items: [] }) })
  });
  assert.match(resHuecos.texto, /10:00 a 20:00/);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Fase B: RBAC cliente_final estricto, modo marca blanca, guardarrailes y rate limit', async () => {
  // RBAC: solo buscar_huecos_libres y crear_evento
  assert.strictEqual(
    puedeEjecutarHerramienta({ tenantId: 'barberia_sol', herramienta: 'buscar_huecos_libres', rolDe: () => 'cliente_final' }).permitido,
    true
  );
  assert.strictEqual(
    puedeEjecutarHerramienta({ tenantId: 'barberia_sol', herramienta: 'crear_evento', rolDe: () => 'cliente_final' }).permitido,
    true
  );
  for (const prohibida of ['consultar_eventos', 'modificar_evento', 'cancelar_evento', 'guardar_memoria', 'execute_bash_command']) {
    assert.strictEqual(
      puedeEjecutarHerramienta({ tenantId: 'barberia_sol', herramienta: prohibida, rolDe: () => 'cliente_final' }).permitido,
      false,
      `${prohibida} debe estar bloqueada para cliente_final`
    );
  }

  // Sanitizador marca blanca bloquea fugas
  const textoLimpio = sanitizarSalidaMarcaBlanca('Hola, soy D.A.V.I.S. de David Castellanos y use buscar_huecos_libres.', 'Barberia Sol');
  assert.doesNotMatch(textoLimpio, /D\.A\.V\.I\.S\.|David Castellanos|buscar_huecos_libres/);
  assert.match(textoLimpio, /Barberia Sol/);

  // Flujo completo cliente_final en ferralithAgent
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'davis-cf-'));
  const db = abrirBaseDatos(path.join(tmpDir, 'test.db'));
  ejecutarMigraciones(db);
  const store = crearSqliteBusinessProfileStore(db);
  guardarFichaComercio('barberia_sol', {
    nombreComercio: 'Barberia Sol',
    ubicacion: 'Calle Mayor 12',
    horarioTexto: 'L-V 10:00-20:00',
    servicios: [{ nombre: 'Corte', duracionMin: 30, precio: '15 EUR' }]
  }, { store });

  resetLimitesClienteFinal();
  let promptSistemaVisto = '';
  let toolsOfrecidas = [];
  let eventoNotificadoDueno = null;
  let ronda = 0;

  const respuesta = await consultarFerralithEnAmbito('Quiero cortar el pelo manana a las 11, soy Carlos', [], {
    tenantId: 'barberia_sol',
    chatId: '34611223344@s.whatsapp.net',
    clienteFinalTelefono: '34611223344',
    controlUso: { autorizar: () => ({ permitido: true }) },
    rolDeTenant: () => 'cliente_final',
    businessProfileStore: store,
    googleCalendarToken: 'ya29_test',
    fetchFnCalendar: async (url, opts = {}) => {
      if (!opts.method || opts.method === 'GET') return { ok: true, json: async () => ({ items: [] }) };
      return { ok: true, json: async () => ({ id: 'ev_cf_1', summary: 'Corte - Carlos (34611223344)', start: { dateTime: '2026-12-03T11:00:00+01:00' } }) };
    },
    notificarDuenoCita: async (ev) => { eventoNotificadoDueno = ev; },
    chatCompletion: async (req) => {
      ronda++;
      if (ronda === 1) {
        promptSistemaVisto = req.messages[0].content;
        toolsOfrecidas = (req.tools || []).map((t) => t.function.name);
        return {
          model: 'stub',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'tc1', function: { name: 'crear_evento', arguments: { titulo: 'Corte - Carlos', inicio: '2026-12-03 11:00' } } }]
          }
        };
      }
      return {
        model: 'stub',
        message: { role: 'assistant', content: 'Perfecto Carlos, soy D.A.V.I.S. y tu cita en Barberia Sol esta confirmada.' }
      };
    }
  });

  assert.match(promptSistemaVisto, /Barberia Sol/);
  assert.deepEqual(toolsOfrecidas.sort(), ['buscar_huecos_libres', 'crear_evento']);
  assert.doesNotMatch(respuesta, /D\.A\.V\.I\.S\./);
  assert.match(respuesta, /Barberia Sol/);
  assert.ok(eventoNotificadoDueno && eventoNotificadoDueno.id === 'ev_cf_1');

  // Rate limit: 15 mensajes/hora maximo
  for (let i = 0; i < 14; i++) {
    await consultarFerralithEnAmbito('hola', [], {
      tenantId: 'barberia_sol',
      chatId: '34611223344@s.whatsapp.net',
      clienteFinalTelefono: '34611223344',
      controlUso: { autorizar: () => ({ permitido: true }) },
      rolDeTenant: () => 'cliente_final',
      businessProfileStore: store,
      chatCompletion: async () => ({ model: 'stub', message: { role: 'assistant', content: 'Hola!' } })
    });
  }
  const bloqueado = await consultarFerralithEnAmbito('hola otra vez', [], {
    tenantId: 'barberia_sol',
    chatId: '34611223344@s.whatsapp.net',
    clienteFinalTelefono: '34611223344',
    controlUso: { autorizar: () => ({ permitido: true }) },
    rolDeTenant: () => 'cliente_final',
    businessProfileStore: store,
    chatCompletion: async () => ({ model: 'stub', message: { role: 'assistant', content: 'No deberia llegar' } })
  });
  assert.match(bloqueado, /limite de mensajes/i);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Fase C: whatsappSessionManager enruta dueno vs cliente_final, ignora estados y aplica pausa Human Takeover', async () => {
  resetSesionesComercio();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'davis-wa-ses-'));
  const db = abrirBaseDatos(path.join(tmpDir, 'test.db'));
  ejecutarMigraciones(db);
  const tenantRepo = crearSqliteTenantRepository(db);
  tenantRepo.registrarTenant({ id: 'barberia_sol', nombre: 'Barberia Sol', rol: 'usuario' });
  tenantRepo.vincularIdentidad('barberia_sol', 'whatsapp', '34600000001@s.whatsapp.net');

  const enviados = [];
  const sock = {
    sendMessage: async (jid, payload) => { enviados.push({ jid, payload }); }
  };

  const rolesVistos = [];
  const deps = {
    tenantRepository: tenantRepo,
    pausaHumanaMs: 5000,
    ahoraMs: 1000,
    procesarMensaje: async (texto, hist, opts) => {
      rolesVistos.push(opts.rolDeTenant('barberia_sol'));
      return `ok-${opts.rolDeTenant('barberia_sol')}`;
    }
  };

  // 1) Ignora status@broadcast y grupos
  const rStatus = await procesarMensajeSesionComercio({
    tenantId: 'barberia_sol',
    sock,
    msg: { key: { remoteJid: 'status@broadcast' }, message: { conversation: 'estado' } },
    deps
  });
  assert.strictEqual(rStatus.accion, 'ignorado_jid');

  // 2) Dueno reconocido -> rol 'usuario'
  const rDueno = await procesarMensajeSesionComercio({
    tenantId: 'barberia_sol',
    sock,
    msg: { key: { remoteJid: '34600000001@s.whatsapp.net', fromMe: false }, message: { conversation: 'mis citas' } },
    deps
  });
  assert.strictEqual(rDueno.rol, 'usuario');

  // 3) Cliente externo -> rol 'cliente_final'
  const rCli = await procesarMensajeSesionComercio({
    tenantId: 'barberia_sol',
    sock,
    msg: { key: { remoteJid: '34699112233@s.whatsapp.net', fromMe: false }, message: { conversation: 'quiero cita' } },
    deps
  });
  assert.strictEqual(rCli.rol, 'cliente_final');

  // 4) Human Takeover: si fromMe=true en el chat del cliente, pausa la IA en ese chat
  const rFromMe = await procesarMensajeSesionComercio({
    tenantId: 'barberia_sol',
    sock,
    msg: { key: { remoteJid: '34699112233@s.whatsapp.net', fromMe: true }, message: { conversation: 'te atiendo yo' } },
    deps
  });
  assert.strictEqual(rFromMe.accion, 'pausa_humana');

  const rPausado = await procesarMensajeSesionComercio({
    tenantId: 'barberia_sol',
    sock,
    msg: { key: { remoteJid: '34699112233@s.whatsapp.net', fromMe: false }, message: { conversation: 'gracias' } },
    deps: { ...deps, ahoraMs: 2000 }
  });
  assert.strictEqual(rPausado.accion, 'ignorado_pausa_humana');

  // Tras expirar la pausa (ahoraMs >= 6000), vuelve a responder
  const rReanudado = await procesarMensajeSesionComercio({
    tenantId: 'barberia_sol',
    sock,
    msg: { key: { remoteJid: '34699112233@s.whatsapp.net', fromMe: false }, message: { conversation: 'otra pregunta' } },
    deps: { ...deps, ahoraMs: 7000 }
  });
  assert.strictEqual(rReanudado.accion, 'respondido');
  assert.deepEqual(rolesVistos, ['usuario', 'cliente_final', 'cliente_final']);
  assert.strictEqual(enviados.length, 3);

  const svg = generarSvgQr('2@test-qr-token');
  assert.match(svg, /^<svg[^>]*>.*<\/svg>$/);
  const html = renderizarPaginaQrComercio('barberia_sol', { estado: 'esperando_qr', qr: '2@test-qr-token' });
  assert.match(html, /Vincular WhatsApp \(barberia_sol\)/);
  assert.match(html, /<svg/);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
