import test from 'node:test';
import assert from 'node:assert/strict';
import { aplicarAliasEntorno } from '../../src/config/envCompat.js';

test('FERRALITH_X se copia a DAVIS_X cuando DAVIS_X no existe', () => {
  const env = { FERRALITH_FOO: 'a' };
  const r = aplicarAliasEntorno(env);
  assert.equal(env.DAVIS_FOO, 'a');
  assert.deepEqual(r, ['DAVIS_FOO']);
});

test('si ambas existen gana DAVIS_X y no se pisa', () => {
  const env = { FERRALITH_FOO: 'nuevo', DAVIS_FOO: 'viejo' };
  const r = aplicarAliasEntorno(env);
  assert.equal(env.DAVIS_FOO, 'viejo');
  assert.deepEqual(r, []);
});

test('sin variables FERRALITH_* no cambia nada', () => {
  const env = { DAVIS_FOO: 'x', OTRA: 'y' };
  aplicarAliasEntorno(env);
  assert.deepEqual(env, { DAVIS_FOO: 'x', OTRA: 'y' });
});
