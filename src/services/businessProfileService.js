/**
 * businessProfileService.js - Ficha de negocio multi-tenant para modo recepcion marca blanca.
 *
 * Strict Policy: Zero Emojis.
 */
import { TENANT_PROPIETARIO, afirmarTenantId } from '../core/tenancy.js';

let storePorDefecto = null;

export function registrarStoreBusinessProfilePorDefecto(store) {
  storePorDefecto = store || null;
}

export function crearSqliteBusinessProfileStore(db) {
  const upsert = db.prepare(`
    INSERT INTO tenant_business_profiles (
      tenant_id, nombre_comercio, sector, ubicacion, horario_texto,
      hora_inicio_laboral, hora_fin_laboral, servicios_json,
      instrucciones_extra, notificar_dueno_reservas, actualizado_en
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id) DO UPDATE SET
      nombre_comercio = excluded.nombre_comercio,
      sector = excluded.sector,
      ubicacion = excluded.ubicacion,
      horario_texto = excluded.horario_texto,
      hora_inicio_laboral = excluded.hora_inicio_laboral,
      hora_fin_laboral = excluded.hora_fin_laboral,
      servicios_json = excluded.servicios_json,
      instrucciones_extra = excluded.instrucciones_extra,
      notificar_dueno_reservas = excluded.notificar_dueno_reservas,
      actualizado_en = excluded.actualizado_en
  `);
  const getByTenant = db.prepare('SELECT * FROM tenant_business_profiles WHERE tenant_id = ?');

  return {
    guardar(tenantId, perfil) {
      afirmarTenantId(tenantId);
      const ahora = new Date().toISOString();
      upsert.run(
        tenantId,
        String(perfil.nombreComercio || '').trim(),
        String(perfil.sector || '').trim(),
        String(perfil.ubicacion || '').trim(),
        String(perfil.horarioTexto || '').trim(),
        Number.isFinite(Number(perfil.horaInicioLaboral)) ? Number(perfil.horaInicioLaboral) : 9,
        Number.isFinite(Number(perfil.horaFinLaboral)) ? Number(perfil.horaFinLaboral) : 20,
        JSON.stringify(Array.isArray(perfil.servicios) ? perfil.servicios : []),
        String(perfil.instruccionesExtra || '').trim(),
        perfil.notificarDuenoReservas === false || perfil.notificarDuenoReservas === 0 ? 0 : 1,
        ahora
      );
      return this.obtener(tenantId);
    },
    obtener(tenantId) {
      afirmarTenantId(tenantId);
      const row = getByTenant.get(tenantId);
      if (!row) return null;
      let servicios = [];
      try {
        servicios = JSON.parse(row.servicios_json || '[]');
      } catch {
        servicios = [];
      }
      return {
        tenantId: row.tenant_id,
        nombreComercio: row.nombre_comercio || '',
        sector: row.sector || '',
        ubicacion: row.ubicacion || '',
        horarioTexto: row.horario_texto || '',
        horaInicioLaboral: Number(row.hora_inicio_laboral ?? 9),
        horaFinLaboral: Number(row.hora_fin_laboral ?? 20),
        servicios: Array.isArray(servicios) ? servicios : [],
        instruccionesExtra: row.instrucciones_extra || '',
        notificarDuenoReservas: row.notificar_dueno_reservas !== 0,
        actualizadoEn: row.actualizado_en
      };
    }
  };
}

function normalizarServicios(servicios) {
  if (!servicios) return [];
  if (Array.isArray(servicios)) {
    return servicios
      .map((s) => {
        if (typeof s === 'string') return { nombre: s.trim(), duracionMin: 30, precio: '' };
        if (s && typeof s === 'object') {
          return {
            nombre: String(s.nombre || s.name || '').trim(),
            duracionMin: Number(s.duracionMin || s.duracion || 30) || 30,
            precio: String(s.precio || '').trim()
          };
        }
        return null;
      })
      .filter((s) => s && s.nombre);
  }
  return String(servicios)
    .split(/[;\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((nombre) => ({ nombre, duracionMin: 30, precio: '' }));
}

export function guardarFichaComercio(tenantId = TENANT_PROPIETARIO, datos = {}, deps = {}) {
  const tid = tenantId || TENANT_PROPIETARIO;
  afirmarTenantId(tid);
  const store = deps.store || storePorDefecto;
  if (!store) {
    return { ok: false, error: 'Persistencia de fichas de comercio no disponible.' };
  }
  const previa = store.obtener(tid) || {};
  const perfil = {
    nombreComercio: datos.nombreComercio !== undefined ? datos.nombreComercio : (previa.nombreComercio || ''),
    sector: datos.sector !== undefined ? datos.sector : (previa.sector || ''),
    ubicacion: datos.ubicacion !== undefined ? datos.ubicacion : (previa.ubicacion || ''),
    horarioTexto: datos.horarioTexto !== undefined ? datos.horarioTexto : (previa.horarioTexto || ''),
    horaInicioLaboral: datos.horaInicioLaboral !== undefined ? Number(datos.horaInicioLaboral) : (previa.horaInicioLaboral ?? 9),
    horaFinLaboral: datos.horaFinLaboral !== undefined ? Number(datos.horaFinLaboral) : (previa.horaFinLaboral ?? 20),
    servicios: datos.servicios !== undefined ? normalizarServicios(datos.servicios) : (previa.servicios || []),
    instruccionesExtra: datos.instruccionesExtra !== undefined ? datos.instruccionesExtra : (previa.instruccionesExtra || ''),
    notificarDuenoReservas: datos.notificarDuenoReservas !== undefined ? Boolean(datos.notificarDuenoReservas) : (previa.notificarDuenoReservas ?? true)
  };
  if (!String(perfil.nombreComercio || '').trim()) {
    return { ok: false, error: 'Especifica al menos el nombre del comercio.' };
  }
  const guardada = store.guardar(tid, perfil);
  return { ok: true, ficha: guardada };
}

export function obtenerFichaComercio(tenantId = TENANT_PROPIETARIO, deps = {}) {
  const tid = tenantId || TENANT_PROPIETARIO;
  afirmarTenantId(tid);
  const store = deps.store || storePorDefecto;
  if (!store) return null;
  return store.obtener(tid);
}

export function formatearFichaParaPrompt(ficha) {
  if (!ficha || !ficha.nombreComercio) return '';
  const lineas = [`Comercio: ${ficha.nombreComercio}`];
  if (ficha.sector) lineas.push(`Sector: ${ficha.sector}`);
  if (ficha.ubicacion) lineas.push(`Ubicacion: ${ficha.ubicacion}`);
  if (ficha.horarioTexto) {
    lineas.push(`Horario: ${ficha.horarioTexto}`);
  } else {
    lineas.push(`Horario laboral: ${String(ficha.horaInicioLaboral ?? 9).padStart(2, '0')}:00 a ${String(ficha.horaFinLaboral ?? 20).padStart(2, '0')}:00`);
  }
  if (Array.isArray(ficha.servicios) && ficha.servicios.length > 0) {
    const lista = ficha.servicios.map((s) => {
      const partes = [s.nombre];
      if (s.duracionMin) partes.push(`${s.duracionMin} min`);
      if (s.precio) partes.push(s.precio);
      return partes.join(' - ');
    });
    lineas.push(`Servicios: ${lista.join(' | ')}`);
  }
  if (ficha.instruccionesExtra) {
    lineas.push(`Reglas del comercio: ${ficha.instruccionesExtra}`);
  }
  return lineas.join('\n');
}
