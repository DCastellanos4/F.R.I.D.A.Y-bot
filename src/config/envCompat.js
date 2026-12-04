// Compatibilidad de nombres de entorno durante la migracion a Ferralith.
// Las variables nuevas FERRALITH_* se aceptan en cualquier sitio donde el
// codigo lee DAVIS_*: si FERRALITH_X existe y DAVIS_X no, se copia a DAVIS_X.
// Si ambas existen, gana DAVIS_X (valor ya en uso en produccion) para que
// una migracion parcial del .env no cambie el comportamiento. No imprime ni
// registra valores.
export function aplicarAliasEntorno(env = process.env) {
  const aplicadas = [];
  for (const clave of Object.keys(env)) {
    if (!clave.startsWith('FERRALITH_')) continue;
    const vieja = 'DAVIS_' + clave.slice('FERRALITH_'.length);
    if (env[vieja] === undefined && env[clave] !== undefined) {
      env[vieja] = env[clave];
      aplicadas.push(vieja);
    }
  }
  return aplicadas;
}

aplicarAliasEntorno();
