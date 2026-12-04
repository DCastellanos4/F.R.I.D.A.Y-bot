# Calendario Google en Produccion (Ferralith)

Especificacion tecnica y funcional para llevar la integracion exclusiva de Google Calendar API v3 a produccion multi-tenant.

## 1. Correcciones criticas previas a produccion

### 1.1 Ruta determinista de consulta diaria (`src/core/ferralithAgent.js`)
- **Multi-tenant con RBAC:** Eliminar el bloqueo fijo `tenantId !== 'propietario'`. En su lugar, validar con `puedeEjecutarHerramienta({ tenantId, herramienta: 'consultar_eventos', rolDe, permisosDe, permitidasUsuario })`.
- **OAuth del tenant:** Usar siempre `depsCalendarioDe(opciones)` para resolver el `refresh_token` cifrado en SQLite del tenant activo.
- **Zona horaria `Europe/Madrid`:** Calcular el inicio (`00:00:00`) y fin (`23:59:59`) del dia actual en `Europe/Madrid` (independiente de la zona UTC del VPS) y formatear las horas con `timeZone: 'Europe/Madrid'`.

### 1.2 Permisos RBAC para comercios (`src/services/rbacService.js`)
- Mover `conectar_google`, `consultar_eventos`, `crear_evento`, `modificar_evento`, `cancelar_evento` (y las nuevas herramientas `buscar_huecos_libres`, `listar_calendarios`) a la clase `datos_tenant`.
- Exportar el preset `HERRAMIENTAS_COMERCIO_CALENDARIO` para facilitar el alta de comercios.
- Cada tenant opera exclusivamente sobre su propio Google Calendar mediante su `refresh_token` aislado en `tenant_oauth_tokens`.

---

## 2. Funcionalidades clave de producto

### 2.1 Deteccion de conflictos de horario y huecos libres
- **Deteccion de solapes:** `crearEvento` y `modificarEvento` (cuando se crea o cambia franja horaria de un evento con hora) consultan los eventos existentes en el rango `[inicio, fin]`. Si hay solape y `ignorarConflictos !== true`, devuelven `{ ok: false, conflicto: true, conflictos, error }`.
- **Huecos libres:** Nueva funcion `buscarHuecosLibres({ fecha, desde, hasta, duracionMinutos, horaInicioLaboral, horaFinLaboral, calendarId }, deps)` y herramienta `buscar_huecos_libres`. Calcula los intervalos disponibles dentro del horario laboral en `Europe/Madrid`.

### 2.2 Eventos de dia completo y recurrentes (`RRULE`)
- **Dia completo:** Parametro `todoElDia: true`. En Google Calendar API v3 envia `start: { date: 'YYYY-MM-DD' }` y `end: { date: 'YYYY-MM-DD' }` (dia siguiente exclusivo). `consultarEventos` expone `esTodoElDia: true`.
- **Recurrencia:** Parametros `rrule` (ej. `RRULE:FREQ=WEEKLY;BYDAY=MO,WE`) o `recurrencia` (`diario`, `semanal`, `mensual`, `anual`, `laborables`), enviados en `recurrence: [...]` de Google Calendar.

### 2.3 Recordatorios previos automaticos de citas
- **Nativo en Google Calendar:** `crearEvento` acepta `recordatorioMinutos` (por defecto `30`; `0` para desactivar) y envia `reminders: { useDefault: false, overrides: [{ method: 'popup', minutes }] }`.
- **Aviso proactivo por WhatsApp:** `comprobarRecordatoriosCitas({ minutosAntes = 30, calendarId }, deps)` consulta citas proximas en Google Calendar, deduplica por `id + inicio` y dispara aviso por WhatsApp desde `proactiveMonitors.js`.

### 2.4 Multiples calendarios, invitados y ubicacion
- **Multiples calendarios:** Nueva funcion `listarCalendarios(deps)` (`/users/me/calendarList`) y herramienta `listar_calendarios`. Todas las operaciones aceptan `calendarId` (por defecto `'primary'`).
- **Invitados (`invitados`):** Lista de emails (array o cadena separada por comas) mapeada a `attendees: [{ email }]`.
- **Ubicacion (`ubicacion`):** Cadena mapeada a `location` en Google Calendar y devuelta en consultas.

### 2.5 Confirmacion por WhatsApp al terminar OAuth
- Al completarse `GET /oauth/google/callback` en `api.js` con exito:
  - Para `propietario`: se encola una alerta en `alertQueueService` que `proactiveMonitors.js` envia al WhatsApp de David.
  - Para comercios (`tenantId !== 'propietario'`): si el tenant tiene identidad `whatsapp` registrada en SQLite, se encola con `tenantId` y `destinatarioJid` para que `proactiveMonitors.js` envie la confirmacion directamente al chat del comercio.

---

## 3. Pendiente fuera de este alcance
- Dominio propio + HTTPS fijo (sustituyendo `trycloudflare.com`) y publicacion/verificacion de la app en Google Cloud Console (se abordara cuando el dominio este disponible).
