/**
 * Migraciones versionadas en SQL crudo.
 *
 * Cada migracion se aplica dentro de su propia transaccion y queda
 * registrada en schema_migrations; las ya aplicadas se saltan, asi que
 * ejecutarMigraciones es idempotente. Para cambiar el esquema se anade
 * una migracion NUEVA al final; las aplicadas no se editan jamas.
 *
 * Strict Policy: Zero Emojis.
 */
export const MIGRACIONES = [
  {
    version: 1,
    nombre: '001_esquema_inicial',
    sql: `
      CREATE TABLE meta (
        clave TEXT PRIMARY KEY,
        valor TEXT NOT NULL
      );

      CREATE TABLE memorias (
        id TEXT PRIMARY KEY,
        sujeto TEXT NOT NULL,
        dato TEXT NOT NULL,
        categoria TEXT NOT NULL DEFAULT 'general',
        tags TEXT NOT NULL DEFAULT '[]',
        fecha_registro TEXT NOT NULL,
        fecha_local TEXT,
        cifrado TEXT,
        salt TEXT,
        iv TEXT,
        tag TEXT
      );
      CREATE INDEX idx_memorias_categoria ON memorias(categoria);
      CREATE INDEX idx_memorias_sujeto ON memorias(sujeto);

      CREATE TABLE usuarios (
        telefono TEXT PRIMARY KEY,
        primer_contacto TEXT NOT NULL,
        ultimo_acceso TEXT NOT NULL
      );

      CREATE TABLE finanzas_gastos (
        id TEXT PRIMARY KEY,
        importe REAL NOT NULL CHECK (importe > 0),
        comercio TEXT NOT NULL,
        categoria TEXT NOT NULL,
        fecha TEXT NOT NULL,
        notas TEXT,
        origen TEXT NOT NULL DEFAULT 'manual',
        creado_en TEXT NOT NULL
      );
      CREATE INDEX idx_gastos_fecha ON finanzas_gastos(fecha);
      CREATE INDEX idx_gastos_categoria ON finanzas_gastos(categoria);

      CREATE TABLE finanzas_suscripciones (
        id TEXT PRIMARY KEY,
        nombre TEXT NOT NULL,
        importe REAL NOT NULL CHECK (importe > 0),
        dia_renovacion INTEGER NOT NULL CHECK (dia_renovacion BETWEEN 1 AND 31),
        categoria TEXT NOT NULL,
        ultimo_aviso_para TEXT,
        creada_en TEXT NOT NULL
      );

      CREATE TABLE finanzas_presupuestos (
        categoria TEXT PRIMARY KEY,
        limite REAL NOT NULL CHECK (limite > 0)
      );

      CREATE TABLE finanzas_borradores (
        id TEXT PRIMARY KEY,
        estado TEXT NOT NULL DEFAULT 'pendiente',
        chat_id TEXT,
        datos TEXT NOT NULL,
        dudas TEXT NOT NULL DEFAULT '[]',
        gasto_id TEXT REFERENCES finanzas_gastos(id),
        creado_en TEXT NOT NULL
      );

      CREATE TABLE finanzas_config (
        clave TEXT PRIMARY KEY,
        valor TEXT NOT NULL
      );
    `
  },
  {
    // Fundamentos de tenancy, ADITIVOS: todo dato existente queda en el tenant
    // 'propietario' (DEFAULT). Presupuestos y config cambian de clave primaria
    // (categoria/clave -> tenant+categoria/clave): SQLite no altera PK, asi que
    // se reconstruyen copiando TODAS las filas en la misma transaccion.
    // No se habilita ningun usuario: solo existe el tenant propietario.
    version: 2,
    nombre: '002_tenancy_fundamentos',
    sql: `
      CREATE TABLE tenants (
        id TEXT PRIMARY KEY,
        nombre TEXT NOT NULL,
        rol TEXT NOT NULL DEFAULT 'usuario',
        estado TEXT NOT NULL DEFAULT 'activo',
        creado_en TEXT NOT NULL
      );
      INSERT INTO tenants (id, nombre, rol, estado, creado_en)
        VALUES ('propietario', 'Propietario', 'propietario', 'activo', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

      CREATE TABLE identidades (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        canal TEXT NOT NULL,
        identificador TEXT NOT NULL,
        creada_en TEXT NOT NULL,
        PRIMARY KEY (canal, identificador)
      );

      ALTER TABLE memorias ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'propietario';
      ALTER TABLE finanzas_gastos ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'propietario';
      ALTER TABLE finanzas_suscripciones ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'propietario';
      ALTER TABLE finanzas_borradores ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'propietario';
      CREATE INDEX idx_memorias_tenant ON memorias(tenant_id);
      CREATE INDEX idx_gastos_tenant ON finanzas_gastos(tenant_id);
      CREATE INDEX idx_subs_tenant ON finanzas_suscripciones(tenant_id);
      CREATE INDEX idx_borr_tenant ON finanzas_borradores(tenant_id);

      CREATE TABLE finanzas_presupuestos_t (
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        categoria TEXT NOT NULL,
        limite REAL NOT NULL CHECK (limite > 0),
        PRIMARY KEY (tenant_id, categoria)
      );
      INSERT INTO finanzas_presupuestos_t (categoria, limite)
        SELECT categoria, limite FROM finanzas_presupuestos ORDER BY rowid;
      DROP TABLE finanzas_presupuestos;
      ALTER TABLE finanzas_presupuestos_t RENAME TO finanzas_presupuestos;

      CREATE TABLE finanzas_config_t (
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        clave TEXT NOT NULL,
        valor TEXT NOT NULL,
        PRIMARY KEY (tenant_id, clave)
      );
      INSERT INTO finanzas_config_t (clave, valor)
        SELECT clave, valor FROM finanzas_config ORDER BY rowid;
      DROP TABLE finanzas_config;
      ALTER TABLE finanzas_config_t RENAME TO finanzas_config;

      -- Libro persistente de TOKENS reales (no coste). Sin precios aqui.
      CREATE TABLE uso_tokens (
        tenant_id TEXT NOT NULL,
        dia TEXT NOT NULL,
        modelo TEXT NOT NULL,
        entrada INTEGER NOT NULL DEFAULT 0,
        salida INTEGER NOT NULL DEFAULT 0,
        llamadas INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, dia, modelo)
      );
    `
  },
  {
    // Limites de uso CONFIGURABLES por tenant. ADITIVA (solo CREATE TABLE).
    // Sin fila o con NULL = sin limite: no se inserta ningun valor por defecto
    // ni para el propietario ni para ningun tenant.
    version: 3,
    nombre: '003_limites_uso',
    sql: `
      CREATE TABLE tenant_limites (
        tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
        tokens_dia INTEGER,
        tokens_mes INTEGER,
        peticiones_minuto INTEGER,
        actualizado_en TEXT NOT NULL
      );
      CREATE TABLE tenant_peticiones (
        tenant_id TEXT NOT NULL,
        ventana INTEGER NOT NULL,
        n INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, ventana)
      );
    `
  },
  {
    version: 4,
    nombre: '004_medicion_pendiente',
    sql: `
      CREATE TABLE tenant_medicion_pendiente (
        tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
        ticket TEXT NOT NULL,
        iniciada_en TEXT NOT NULL
      );
    `
  },
  {
    version: 5,
    nombre: '005_permisos_tenant',
    sql: `
      CREATE TABLE tenant_herramientas (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        herramienta TEXT NOT NULL,
        PRIMARY KEY (tenant_id,herramienta)
      );
    `
  },
  {
    // RF-01 (ERS proximo nivel): desacoplamiento asincrono. ADITIVA.
    // outbox_events: cada mensaje aceptado por un canal se persiste AQUI en
    // la misma transaccion que su registro, antes de cualquier procesamiento;
    // una caida del proceso nunca pierde un mensaje aceptado.
    // job_checkpoints: progreso por ronda de herramientas de cada trabajo,
    // para reanudar sin repetir herramientas con efectos ya ejecutados.
    // channel_responses: respuestas pendientes de entregar al canal; el id
    // determinista por trabajo hace la entrega idempotente ante reintentos.
    version: 6,
    nombre: '006_outbox_jobs',
    sql: `
      CREATE TABLE outbox_events (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        canal TEXT NOT NULL,
        tipo TEXT NOT NULL,
        payload TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'pendiente',
        intentos INTEGER NOT NULL DEFAULT 0,
        creado_en TEXT NOT NULL,
        disponible_en TEXT NOT NULL,
        reclamado_en TEXT,
        procesado_en TEXT,
        ultimo_error TEXT
      );
      CREATE INDEX idx_outbox_estado ON outbox_events(estado, disponible_en);

      CREATE TABLE job_checkpoints (
        job_id TEXT NOT NULL REFERENCES outbox_events(id),
        ronda INTEGER NOT NULL,
        estado TEXT NOT NULL,
        creado_en TEXT NOT NULL,
        PRIMARY KEY (job_id, ronda)
      );

      CREATE TABLE channel_responses (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES outbox_events(id),
        canal TEXT NOT NULL,
        destinatario TEXT NOT NULL,
        payload TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'pendiente',
        creado_en TEXT NOT NULL,
        entregado_en TEXT
      );
      CREATE INDEX idx_respuestas_pendientes ON channel_responses(estado, canal);
    `
  },
  {
    // RNF-04 (ERS proximo nivel): auditoria de herramientas con cadena de
    // hashes SHA256. ADITIVA. Solo se guardan HASHES de argumentos y
    // respuestas (nunca el contenido: privacidad y secretos). La cadena
    // hace evidente la manipulacion de filas pasadas; NO es firma
    // criptografica ni inmutabilidad (quien escribe la DB puede rehacer la
    // cadena entera): brecha declarada frente al RNF.
    version: 7,
    nombre: '007_auditoria_herramientas',
    sql: `
      CREATE TABLE audit_herramientas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        herramienta TEXT NOT NULL,
        args_sha256 TEXT NOT NULL,
        respuesta_sha256 TEXT,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL,
        creado_en TEXT NOT NULL
      );
      CREATE INDEX idx_audit_tenant ON audit_herramientas(tenant_id, id);
    `
  },
  {
    // RF-01: estado 'enviando' con marca temporal en channel_responses.
    // ADITIVA. Una respuesta en 'enviando' mas alla de la expiracion es
    // INCIERTA (el envio pudo resolverse antes de la caida): pasa a
    // 'incierto' para reconciliacion y NUNCA se reenvia automaticamente.
    version: 8,
    nombre: '008_outbox_enviando',
    sql: `
      ALTER TABLE channel_responses ADD COLUMN enviando_en TEXT;
    `
  },
  {
    // Registro durable de conciliaciones de medicion pendiente (protocolo
    // documentado en docs/tenancy.md): "registrar prueba de conciliacion
    // sin contenido privado". ADITIVA. La escribe el CLI de administracion
    // en la misma transaccion que confirma el ticket.
    version: 9,
    nombre: '009_medicion_conciliada',
    sql: `
      CREATE TABLE tenant_medicion_conciliada (
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        ticket TEXT NOT NULL,
        dia TEXT NOT NULL,
        modelo TEXT NOT NULL,
        entrada INTEGER NOT NULL,
        salida INTEGER NOT NULL,
        evidencia TEXT NOT NULL,
        conciliada_en TEXT NOT NULL,
        PRIMARY KEY (tenant_id, ticket)
      );
    `
  },
  {
    version: 10,
    nombre: '010_outbox_claim_lease',
    sql: `
      ALTER TABLE outbox_events ADD COLUMN transporte TEXT NOT NULL DEFAULT 'sqlite';
      ALTER TABLE outbox_events ADD COLUMN claim_token TEXT;
      ALTER TABLE outbox_events ADD COLUMN lease_until TEXT;
      CREATE INDEX idx_outbox_lease ON outbox_events(estado, lease_until);
    `
  },
  {
    version: 11,
    nombre: '011_unificacion_sqlite_total',
    sql: `
      CREATE TABLE IF NOT EXISTS recordatorios (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        chat_id TEXT NOT NULL,
        mensaje TEXT NOT NULL,
        fecha_objetivo TEXT NOT NULL,
        recurrencia TEXT,
        estado TEXT NOT NULL DEFAULT 'pendiente',
        creado_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_recordatorios_tenant_estado ON recordatorios(tenant_id, estado);

      CREATE TABLE IF NOT EXISTS snoozes (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        chat_id TEXT NOT NULL,
        mensaje_original_id TEXT,
        fecha_aviso TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'pendiente',
        creado_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_snoozes_tenant ON snoozes(tenant_id, estado);

      CREATE TABLE IF NOT EXISTS habitos (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        nombre TEXT NOT NULL,
        frecuencia TEXT NOT NULL DEFAULT 'diaria',
        dias TEXT NOT NULL DEFAULT '[]',
        hora TEXT,
        activo INTEGER NOT NULL DEFAULT 1,
        creado_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_habitos_tenant ON habitos(tenant_id, activo);

      CREATE TABLE IF NOT EXISTS habitos_logs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        habito_id TEXT NOT NULL,
        fecha TEXT NOT NULL,
        completado INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_habitos_logs_tenant ON habitos_logs(tenant_id, habito_id, fecha);

      CREATE TABLE IF NOT EXISTS lista_compra (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        item TEXT NOT NULL,
        cantidad TEXT NOT NULL DEFAULT '1',
        tachado INTEGER NOT NULL DEFAULT 0,
        fecha TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_compra_tenant ON lista_compra(tenant_id, tachado);

      CREATE TABLE IF NOT EXISTS contactos (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        nombre TEXT NOT NULL,
        telefono TEXT,
        notas TEXT,
        creado_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_contactos_tenant ON contactos(tenant_id, nombre);

      CREATE TABLE IF NOT EXISTS quedadas_agenda (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        titulo TEXT NOT NULL,
        fecha TEXT NOT NULL,
        participantes TEXT NOT NULL DEFAULT '[]',
        descripcion TEXT,
        creado_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_quedadas_tenant ON quedadas_agenda(tenant_id, fecha);

      CREATE TABLE IF NOT EXISTS estudio_entregas (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        asignatura TEXT NOT NULL,
        descripcion TEXT NOT NULL,
        fecha_limite TEXT NOT NULL,
        completada INTEGER NOT NULL DEFAULT 0,
        creada_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_entregas_tenant ON estudio_entregas(tenant_id, completada);

      CREATE TABLE IF NOT EXISTS estudio_flashcards (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        asignatura TEXT NOT NULL,
        pregunta TEXT NOT NULL,
        respuesta TEXT NOT NULL,
        proximo_repaso TEXT NOT NULL,
        intervalo_dias INTEGER NOT NULL DEFAULT 1,
        facilidad REAL NOT NULL DEFAULT 2.5,
        repeticiones INTEGER NOT NULL DEFAULT 0,
        creada_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_flashcards_tenant ON estudio_flashcards(tenant_id, proximo_repaso);

      CREATE TABLE IF NOT EXISTS ideas (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        texto TEXT NOT NULL,
        prioridad TEXT NOT NULL DEFAULT 'media',
        tags TEXT NOT NULL DEFAULT '[]',
        creada_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ideas_tenant ON ideas(tenant_id, prioridad);

      CREATE TABLE IF NOT EXISTS articulos_vigilados (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        url TEXT NOT NULL,
        titulo TEXT,
        precio_objetivo REAL,
        precio_actual REAL,
        activo INTEGER NOT NULL DEFAULT 1,
        creado_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_articulos_tenant ON articulos_vigilados(tenant_id, activo);

      CREATE TABLE IF NOT EXISTS mensajes_programados (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        jid TEXT NOT NULL,
        mensaje TEXT NOT NULL,
        fecha_envio TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'pendiente',
        creado_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mensajes_prog_tenant ON mensajes_programados(tenant_id, estado);
    `
  },
  {
    version: 12,
    nombre: '012_historial_conversaciones_sqlite',
    sql: `
      CREATE TABLE IF NOT EXISTS conversaciones_historial (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        chat_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        resumen TEXT,
        creado_en TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_historial_chat_tenant ON conversaciones_historial(tenant_id, chat_id, creado_en);
    `
  },
  {
    version: 13,
    nombre: '013_flashcards_ultima_alerta',
    sql: `
      ALTER TABLE estudio_flashcards ADD COLUMN ultima_alerta_en TEXT;
    `
  },
  {
    version: 14,
    nombre: '014_mensajes_programados_whatsapp_id',
    sql: `
      ALTER TABLE mensajes_programados ADD COLUMN whatsapp_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_mensajes_prog_whatsapp_id ON mensajes_programados(whatsapp_id);
    `
  },
  {
    version: 15,
    nombre: '015_knowledge_graph_multitenant',
    sql: `
      CREATE TABLE IF NOT EXISTS knowledge_graph_entidades (
        id TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        nombre TEXT NOT NULL,
        tipo TEXT NOT NULL DEFAULT 'concepto',
        metadata TEXT NOT NULL DEFAULT '{}',
        actualizado_en TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_kg_entidades_tenant ON knowledge_graph_entidades(tenant_id, tipo);
      CREATE INDEX IF NOT EXISTS idx_kg_entidades_nombre ON knowledge_graph_entidades(tenant_id, nombre);

      CREATE TABLE IF NOT EXISTS knowledge_graph_relaciones (
        id TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        origen TEXT NOT NULL,
        destino TEXT NOT NULL,
        relacion TEXT NOT NULL,
        peso REAL NOT NULL DEFAULT 1.0,
        metadata TEXT NOT NULL DEFAULT '{}',
        actualizado_en TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_kg_relaciones_origen ON knowledge_graph_relaciones(tenant_id, origen);
      CREATE INDEX IF NOT EXISTS idx_kg_relaciones_destino ON knowledge_graph_relaciones(tenant_id, destino);
      CREATE INDEX IF NOT EXISTS idx_kg_relaciones_rel ON knowledge_graph_relaciones(tenant_id, origen, destino, relacion);
    `
  },
  {
    version: 16,
    nombre: '016_memoria_procedural_y_rutinas',
    sql: `
      CREATE TABLE IF NOT EXISTS memoria_procedural (
        id TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        dominio TEXT NOT NULL DEFAULT 'general',
        disparador TEXT NOT NULL DEFAULT '',
        regla TEXT NOT NULL,
        origen TEXT NOT NULL DEFAULT 'auto',
        confianza REAL NOT NULL DEFAULT 0.9,
        usos INTEGER NOT NULL DEFAULT 0,
        activa INTEGER NOT NULL DEFAULT 1,
        creado_en TEXT NOT NULL,
        actualizado_en TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_procedural_tenant_activa ON memoria_procedural(tenant_id, activa, dominio);

      CREATE TABLE IF NOT EXISTS rutinas_actividad (
        tenant_id TEXT NOT NULL DEFAULT 'propietario',
        dia_semana INTEGER NOT NULL CHECK (dia_semana BETWEEN 0 AND 6),
        franja_horaria TEXT NOT NULL,
        intencion TEXT NOT NULL,
        herramienta TEXT NOT NULL DEFAULT '',
        conteo INTEGER NOT NULL DEFAULT 1,
        ultima_vez TEXT NOT NULL,
        PRIMARY KEY (tenant_id, dia_semana, franja_horaria, intencion, herramienta)
      );
      CREATE INDEX IF NOT EXISTS idx_rutinas_tenant_dia ON rutinas_actividad(tenant_id, dia_semana, franja_horaria);
    `
  },
  {
    version: 17,
    nombre: '017_tenant_oauth_tokens',
    sql: `
      CREATE TABLE IF NOT EXISTS tenant_oauth_tokens (
        tenant_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        refresh_token_enc TEXT NOT NULL,
        scopes TEXT NOT NULL DEFAULT '',
        creado_en TEXT NOT NULL,
        actualizado_en TEXT NOT NULL,
        PRIMARY KEY (tenant_id, provider)
      );
    `
  },
  {
    version: 18,
    nombre: '018_tenant_business_profiles',
    sql: `
      CREATE TABLE IF NOT EXISTS tenant_business_profiles (
        tenant_id TEXT PRIMARY KEY,
        nombre_comercio TEXT NOT NULL DEFAULT '',
        sector TEXT NOT NULL DEFAULT '',
        ubicacion TEXT NOT NULL DEFAULT '',
        horario_texto TEXT NOT NULL DEFAULT '',
        hora_inicio_laboral INTEGER NOT NULL DEFAULT 9,
        hora_fin_laboral INTEGER NOT NULL DEFAULT 20,
        servicios_json TEXT NOT NULL DEFAULT '[]',
        instrucciones_extra TEXT NOT NULL DEFAULT '',
        notificar_dueno_reservas INTEGER NOT NULL DEFAULT 1,
        actualizado_en TEXT NOT NULL
      );
    `
  }
];

function dormirSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function esBusy(err) {
  return err && (err.code === 'SQLITE_BUSY' || err.code === 'SQLITE_BUSY_SNAPSHOT' || /database is locked/i.test(String(err.message)));
}

/**
 * Aplica las migraciones pendientes de forma SEGURA ENTRE PROCESOS.
 *
 * Varios procesos (p. ej. dos de pm2) abren la misma DB y migran al arrancar.
 * La comprobacion "ya aplicada" y la aplicacion ocurren DENTRO de una unica
 * transaccion BEGIN IMMEDIATE (toma el bloqueo de escritura al empezar): el
 * segundo proceso espera (busy_timeout de la conexion) y, al entrar, RELEE
 * schema_migrations y la salta. Nunca hay "leer fuera, escribir dentro".
 * Si no hay nada pendiente no se toma el bloqueo de escritura. Ante
 * SQLITE_BUSY tras el busy_timeout se reintenta de forma ACOTADA.
 */
export function ejecutarMigraciones(db, { reintentosBusy = 5, esperaBusyMs = 250 } = {}) {
  const asegurarTabla = () => db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      nombre TEXT NOT NULL,
      aplicada_en TEXT NOT NULL
    )
  `);
  const conReintento = (fn) => {
    for (let intento = 0; ; intento++) {
      try {
        return fn();
      } catch (err) {
        if (!esBusy(err) || intento >= reintentosBusy) throw err;
        dormirSync(esperaBusyMs * (intento + 1));
      }
    }
  };

  conReintento(asegurarTabla);
  const hayPendientes = () => {
    const aplicadas = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
    return MIGRACIONES.some((m) => !aplicadas.has(m.version));
  };
  const aplicadasAhora = [];
  if (conReintento(hayPendientes)) {
    for (const migracion of MIGRACIONES) {
      const aplicarUna = db.transaction(() => {
        // Recheck DENTRO de la transaccion IMMEDIATE: otro proceso pudo
        // aplicarla mientras esperabamos el bloqueo.
        const ya = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(migracion.version);
        if (ya) return false;
        db.exec(migracion.sql);
        db.prepare(
          'INSERT INTO schema_migrations (version, nombre, aplicada_en) VALUES (?, ?, ?)'
        ).run(migracion.version, migracion.nombre, new Date().toISOString());
        return true;
      });
      if (conReintento(() => aplicarUna.immediate())) aplicadasAhora.push(migracion.version);
    }
  }
  return { aplicadasAhora, total: MIGRACIONES.length };
}
