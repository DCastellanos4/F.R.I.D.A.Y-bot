/**
 * llm_intent_router_primary.test.js
 * Verifica la clasificacion principal por LLM (sin depender de regex) y el soporte
 * multi-intencion / markdown JSON en intentRouterService.js.
 *
 * Politica estricta: cero emojis.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsearClasificacion,
  clasificarIntencionConModelo,
  limpiarCacheClasificaciones
} from '../../src/core/intentRouterService.js';
import { consultarFerralithEnAmbito } from '../../src/core/ferralithAgent.js';

test('parsearClasificacion soporta JSON con markdown y multiples intenciones', () => {
  const res = parsearClasificacion('```json\n{"intenciones": ["calendario", "correo"], "confianza": 0.92}\n```');
  assert.equal(res.intencion, 'calendario');
  assert.deepEqual(res.intenciones, ['calendario', 'correo']);
  assert.equal(res.confianza, 0.92);

  const suelta = parsearClasificacion('calendario');
  assert.equal(suelta.intencion, 'calendario');
  assert.equal(suelta.confianza, 0.85);
});

test('routerLlmPrincipal permite al LLM clasificar aunque el regex no o coincida otro dominio', async () => {
  limpiarCacheClasificaciones();
  let llamadas = 0;
  let toolsEnRondaPrincipal = [];
  const res = await consultarFerralithEnAmbito('quiero organizar mi agenda y ver mis mails', [], {
    tenantId: 'propietario',
    routerLlmPrincipal: true,
    retornarTraza: true,
    chatCompletion: async (p) => {
      llamadas++;
      if ((p.messages[0]?.content || '').includes('Clasifica la intencion')) {
        return { message: { content: '{"intenciones": ["calendario", "correo"], "confianza": 0.94}' } };
      }
      toolsEnRondaPrincipal = (p.tools || []).map((t) => t.function.name);
      return { message: { content: 'Listo.' } };
    }
  });
  assert.equal(llamadas, 2);
  assert.equal(res.traza.via, 'clasificador');
  assert.deepEqual(res.traza.clasificacion.intenciones, ['calendario', 'correo']);
  assert.ok(toolsEnRondaPrincipal.includes('consultar_eventos'));
  assert.ok(toolsEnRondaPrincipal.includes('listar_correos'));
});

test('clasificarIntencionConModelo devuelve herramientas de todas las intenciones devueltas por el LLM', async () => {
  limpiarCacheClasificaciones();
  const r = await clasificarIntencionConModelo('limpia mi agenda y mira correos', {
    chatCompletion: async () => ({
      message: { content: '{"intencion": "calendario", "intenciones": ["calendario", "correo"], "confianza": 0.91}' }
    })
  });
  const nombres = r.herramientas.map((h) => h.function.name);
  assert.ok(nombres.includes('cancelar_evento'));
  assert.ok(nombres.includes('listar_correos'));
});
