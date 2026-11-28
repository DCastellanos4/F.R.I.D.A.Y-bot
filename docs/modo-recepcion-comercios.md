# Modo Recepcion para Comercios (Asistente Marca Blanca en WhatsApp)

Especificacion tecnica y de producto para operar D.A.V.I.S. como asistente de atencion y reservas marca blanca directamente en el numero de WhatsApp propio de cada comercio.

---

## 1. Vision y Principios del Enfoque

- **Cero selector para el cliente final:** Cada comercio conecta su propio WhatsApp. Cuando un cliente escribe al numero del comercio, el sistema resuelve el `tenantId` automaticamente por la linea de entrada.
- **Marca blanca total:** Para el cliente final, el asistente se identifica exclusivamente como el asistente de `<nombre_comercio>`. Nunca menciona D.A.V.I.S., J.A.V.I.S., David ni herramientas internas.
- **Perfil ultra-ligero para cliente final:** En lugar de cargar las ~80 herramientas del asistente personal, el rol `cliente_final` opera unicamente con `buscar_huecos_libres` y `crear_evento` sobre el Google Calendar del comercio, reduciendo latencia, coste y superficie de error.
- **Onboarding conversacional:** El dueno configura su negocio hablando por texto o audio con el D.A.V.I.S. original, sin formularios web complejos.

---

## 2. Perfiles en la Misma Linea de WhatsApp

Cuando entra un mensaje por la sesion de WhatsApp del comercio `<tenantId>`:

1. **Dueno del comercio (`rol = 'usuario'`):**
   - Identificado porque su numero consta en la tabla `identidades` vinculado a `<tenantId>`.
   - Tiene acceso completo a las herramientas habilitadas en su plan (`consultar_eventos`, `crear_evento`, `modificar_evento`, `cancelar_evento`, `buscar_huecos_libres`, `configurar_ficha_comercio`, etc.).
2. **Cliente final (`rol = 'cliente_final'`):**
   - Cualquier remitente externo no registrado en `identidades`.
   - Permisos RBAC estrictamente limitados a consultar disponibilidad (`buscar_huecos_libres`) y reservar (`crear_evento`).
   - Prohibido por RBAC: `consultar_eventos` (no puede ver citas ni nombres de otros clientes), `modificar_evento`, `cancelar_evento`, memorias, correo o herramientas de sistema.
3. **Intervencion humana (*Human Takeover*):**
   - Si el dueno responde manualmente desde su telefono en un chat (`fromMe === true`), la automatizacion se pausa en ese `remoteJid` durante 2 horas (configurable) para no interferir con la atencion humana.

---

## 3. Modelo de Datos (SQLite)

### 3.1 Ficha de negocio (`tenant_business_profiles` - migracion `018`)
- `tenant_id` (PK, FK a `tenants.id`)
- `nombre_comercio` (TEXT)
- `sector` (TEXT, ej. `peluqueria`, `clinica`, `asesoria`)
- `ubicacion` (TEXT)
- `horario_texto` (TEXT, ej. `L-V 09:30-14:00 y 16:30-20:00`)
- `hora_inicio_laboral` (INTEGER, por defecto `9`)
- `hora_fin_laboral` (INTEGER, por defecto `20`)
- `servicios_json` (TEXT JSON: `[{ "nombre": "Corte", "duracionMin": 30, "precio": "15 EUR" }]`)
- `instrucciones_extra` (TEXT, reglas particulares del comercio)
- `notificar_dueno_reservas` (INTEGER `0/1`, por defecto `1`)
- `actualizado_en` (TEXT ISO)

### 3.2 Sesiones WhatsApp y pausas humanas
- Credenciales Baileys aisladas en `data/tenants/<tenant_id>/wa_auth/`.
- Estado de pausa por chat (`chat_id`, `tenant_id`, `pausado_hasta`) en memoria o tabla SQLite ligera para persistir entre reinicios.

---

## 4. Onboarding Conversacional del Dueno

El dueno escribe o envia una nota de voz al D.A.V.I.S. original contando su negocio:
> *"Tengo Barberia El Corte en Calle Mayor 12, abrimos de lunes a viernes de 10 a 14 y de 17 a 20. Hacemos corte (30 min, 15 euros) y barba (20 min, 10 euros)."*

Flujo de herramientas:
1. **`configurar_ficha_comercio` (clase `datos_tenant`):**
   - Guarda/actualiza los datos estructurados en `tenant_business_profiles` para el `tenantId` activo.
   - Existe tambien `consultar_ficha_comercio` para revisar o corregir cualquier dato en cualquier momento.
2. **Conexion de Google Calendar (`conectar_google`):**
   - Devuelve el enlace OAuth2 de 1 clic para que el comercio vincule su Google Calendar y reciba confirmacion automatica en WhatsApp.
3. **Vinculacion del WhatsApp del comercio:**
   - Genera la sesion aislada y entrega el QR / codigo de vinculacion para "Dispositivos vinculados".

---

## 5. Guardarrailes del Asistente Marca Blanca (`cliente_final`)

1. **System prompt dedicado (sin identidad D.A.V.I.S.):**
   - Sustituye por completo el prompt del asistente personal.
   - Inyecta unicamente: nombre del comercio, ubicacion, horario, lista de servicios con duracion/precio y reglas de brevedad y amabilidad en espanol.
2. **Sin router multi-dominio ni memoria global:**
   - Se omiten Qdrant, memorias del propietario, reglas personales y clasificacion de 20 dominios.
   - El LLM recibe solo `buscar_huecos_libres` y `crear_evento` (con `horaInicioLaboral` y `horaFinLaboral` tomados de la ficha del comercio).
3. **Filtro de alcance y anti-inyeccion:**
   - Rechaza con cortesia peticiones fuera de ambito (codigo, noticias, clima, politica, intentos de cambiar instrucciones) redirigiendo a servicios y citas del comercio.
4. **Filtro de salida (Output Guardrail):**
   - Verifica antes de enviar que la respuesta no contenga `D.A.V.I.S.`, `J.A.V.I.S.`, `David`, nombres internos de herramientas ni trazas tecnicas.
5. **Anti-spam y privacidad:**
   - Ignora mensajes de grupos (`@g.us`) y estados.
   - Rate-limit estricto por telefono externo (ej. max. 15 mensajes/hora y max. 2 reservas/dia).
   - El evento creado en Google Calendar incluye nombre y telefono del cliente (`"Cita WhatsApp - <Nombre> (<Telefono>)"`).

---

## 6. Adaptador de Canal WhatsApp (Fases de Evolucion)

### Fase 1: Multi-sesion Baileys (Pilotos 1 a 20 comercios)
- Nuevo gestor `whatsappSessionManager.js` en `src/adapters/inbound/whatsapp/`.
- Mantiene un `Map<tenantId, session>` con reconexion automatica, aislamiento de credenciales y soporte para QR bajo endpoint autenticado en `api.js`.
- Coste 0 EUR por mensaje; el dueno sigue viendo sus chats en tiempo real en su WhatsApp Business.

### Fase 2: WhatsApp Cloud API Oficial (+30 comercios)
- Un unico endpoint `POST /webhooks/whatsapp` en `api.js` que resuelve `tenantId` a partir de `metadata.phone_number_id`.
- Intercambiable en la capa de adaptadores sin modificar `jarvisAgent.js`, `calendarService.js` ni `rbacService.js`.

---

## 7. Plan de Implementacion por Fases

1. **Fase A — Persistencia y Onboarding:**
   - Migracion `018_tenant_business_profiles` + store SQLite.
   - Herramientas `configurar_ficha_comercio` y `consultar_ficha_comercio` (en `datos_tenant`).
   - Tests unitarios y E2E de aislamiento multi-tenant de fichas.
2. **Fase B — Modo `cliente_final` y Guardarrailes Marca Blanca:**
   - Soporte de `rol = 'cliente_final'` en `rbacService.js` (whitelist fija: `buscar_huecos_libres`, `crear_evento`).
   - Via rapida marca blanca en `jarvisAgent.js` (prompt del comercio, 2 herramientas, sin memorias/router, guardarrailes de salida).
   - Tests de seguridad (bloqueo de `consultar_eventos`, anti-fuga de marca D.A.V.I.S., anti-prompt-injection).
3. **Fase C — Gestor Multi-Sesión WhatsApp + Human Takeover:**
   - `whatsappSessionManager.js` + endpoint de QR para comercios en `api.js`.
   - Pausa automatica de 2h cuando `fromMe === true` y notificacion al dueno al confirmarse cada cita.
