<p align="center">
  <img src="assets/ferralith-banner.png" alt="Ferralith: a hexagonal stone cut by a vein of iron. What it does, it writes down." width="720">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?labelColor=34302B&color=CF7A45" alt="License: MIT"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-20.x+-green.svg?labelColor=34302B&color=CF7A45" alt="Node.js"></a>
  <a href="https://ubuntu.com/"><img src="https://img.shields.io/badge/Platform-Linux%20ARM64%20%7C%20Ubuntu-orange.svg?labelColor=34302B&color=CF7A45" alt="Platform"></a>
  <a href="tests/run_all.js"><img src="https://img.shields.io/badge/Tests-804%20total%20%C2%B7%20802%20passed%20%C2%B7%202%20skipped-green.svg?labelColor=34302B&color=CF7A45" alt="Tests"></a>
  <a href="https://github.com/WhiskeySockets/Baileys"><img src="https://img.shields.io/badge/WhatsApp-Baileys%20MultiDevice-darkgreen.svg?labelColor=34302B&color=CF7A45" alt="WhatsApp"></a>
</p>

**Ferralith** (code name D.A.V.I.S., the name the code and the bot persona still use) is a self-hosted personal AI assistant running 24/7 on an Oracle Cloud VPS under PM2. It pairs a sober J.A.R.V.I.S.-style persona (zero-emoji Spanish) with real SysAdmin and DevOps automation: WhatsApp multi-device chat over the native WebSocket protocol, multi-provider LLM tool calling, local Whisper.cpp voice transcription, Edge-TTS voice replies, and self-healing infrastructure watchdogs.

**What it solves:** one WhatsApp chat as the control surface for one person's digital operations - messaging, reminders, a personal knowledge base, media downloads and administration of a real Linux server, with automated CI quality gates on every push (critical battery at 100%, full suite at 95% or better).

**Documentation:** architecture, engineering decisions, the full feature matrix, security standards and known limitations live on the [project documentation site](https://dcastellanos4.github.io/F.R.I.D.A.Y-bot/).

---

## Architecture at a Glance

```mermaid
%%{init: {"theme":"base","themeVariables":{"primaryColor":"#34302B","primaryTextColor":"#E8E0D0","primaryBorderColor":"#CF7A45","lineColor":"#A59C8E","fontFamily":"Georgia, serif"}}}%%
flowchart LR
    WA["WhatsApp Multi-Device (Baileys)"] --> Bot["whatsappBot.js"]
    API["api.js: REST + GitHub webhook"] --> Agent
    Bot --> Agent["jarvisAgent.js: LLM + tool orchestration"]
    Agent --> S1["Sector 1: WhatsApp, voice and media"]
    Agent --> S2["Sector 2: DevOps and SysAdmin"]
    Agent --> KG["Knowledge Graph Multi-Tenant (SQLite)"]
    Agent --> GH["Agente GitHub Autonomo"]
    Agent --> Cal["Google Calendar Bidireccional"]
    Agent --> Viajes["Transporte Vivo Renfe / GTFS"]
    Mon["Background watchdogs (Docker, disk, SSL, network, fail2ban)"] --> Bot
    Bkp["Backup Nocturno (Ultimo backup)"] --> Bot
```

---

## Capacidades Avanzadas

- **Knowledge Graph en SQLite Multi-Tenant**: Tablas relacionales indexadas (`knowledge_graph_entidades`, `knowledge_graph_relaciones`) con columna `tenant_id` e indices especificos. Busqueda de vecindad y extraccion contextual inyectada en el prompt del LLM sin cruce de datos entre tenants.
- **Google Calendar Bidireccional**: Herramientas `crear_evento`, `modificar_evento`, `cancelar_evento` y `consultar_eventos` con soporte dual: integracion oficial con Google Calendar v3 API y fallback a almacenamiento local estructurado.
- **Transporte Vivo y Precios de Viajes**: Motor `viajesService` conectado a tarifas oficiales de Renfe (AVE, Avlo, Avant, Media Distancia, Cercanias) y red de estaciones GTFS. Seguimiento y vigilancia programada de rutas con alertas de bajadas de precio por la cola de avisos.
- **Agente GitHub Autonomo**: Conjunto de herramientas operativas (`crear_rama_trabajo`, `crear_commit`, `abrir_pull_request`, `empujar_rama`, `ejecutar_tarea_programacion`) con ejecucion segura de Git y GitHub REST API.
- **Copias de Seguridad Nocturnas**: Scheduler en `backupScheduleService.js` con destino por defecto en `D:\Documentos\DAVIS BACKUPS` y cron nocturno (`0 3 * * *`). Politica de conservacion de unicamente el ultimo backup: elimina de forma atomica el backup anterior unicamente tras verificar la creacion exitosa del nuevo contenedor cifrado `.davbak`.
- **Fallback LLM Robusto**: Enrutador de respaldo con prioridad `llama-3.3-70b-versatile` y destierro sistematico de modelos Qwen.

---

## Quickstart

### 1. Requirements
- Node.js v20.x or higher (declared in `engines`)
- Linux host (developed for Ubuntu 22.04 LTS AArch64; service paths assume a Debian-like layout)
- `ffmpeg` and `yt-dlp` installed and present in system PATH
- Playwright Chromium browser: `npm run setup:browser` (required once per server; `npm ci`/`npm install` does not download browser binaries)

### 2. Installation
```bash
git clone https://github.com/DCastellanos4/F.R.I.D.A.Y-bot.git
cd F.R.I.D.A.Y-bot
npm install
npm run setup:browser
```

### 3. Configuration
Copy the configuration template:
```bash
cp .env.example .env
```

Configure required variables in `.env`:
```ini
# Authorized controller phone number (with country code, no +)
AUTHORIZED_USER_PHONE=34XXXXXXXXX

# Dedicated bot phone number
BOT_PHONE=34XXXXXXXXX

# LLM Provider: groq, openai, or ollama
LLM_PROVIDER=groq
OPENAI_API_KEY=gsk_your_api_key_here
OPENAI_BASE_URL=https://api.groq.com/openai/v1
OPENAI_MODEL=llama-3.3-70b-versatile

# REST API Port
PORT=3000

# Secret for the GitHub webhook endpoint
GITHUB_WEBHOOK_SECRET=your_secure_webhook_secret_here

# Encryption Master Key for Automated Backups
BACKUP_PASSPHRASE=your_ultra_secure_backup_passphrase_here
```

### 4. Running the Test Suite
Execute the unified master test runner and zero-emoji compliance scanner:
```bash
node tests/run_all.js
```

### 5. WhatsApp Pairing & Service Startup
Pair WhatsApp via terminal code or QR:
```bash
./vincular-whatsapp.sh
```

Start services under PM2:
```bash
pm2 start ecosystem.config.cjs
pm2 save
```

---

## Configuracion de Tokens y Accesos por Tenant

D.A.V.I.S. opera con aislamiento multi-tenant (`DAVIS_TENANTS_ENABLED=1`, definido en `src/core/tenancy.js`): el `propietario` conserva las rutas historicas en `data/` y cada tenant adicional aisla sus datos en `data/tenants/<tenant_id>/`, mientras que las credenciales de integracion se configuran en el entorno del servidor (`.env` / `DAVIS_ENV_FILE`, nunca por chat).

Resumen de variables principales en `.env`:

| Integracion | Variables principales | Uso |
| :--- | :--- | :--- |
| **Google Calendar y Gmail (OAuth2)** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` (fallback: `GOOGLE_CALENDAR_ACCESS_TOKEN`, `GOOGLE_CALENDAR_ID`, `GOOGLE_GMAIL_ACCESS_TOKEN` / `GMAIL_ACCESS_TOKEN`) | Lectura/escritura de agenda y correo con renovacion automatica de token |
| **LLMs y Voz** | `LLM_PROVIDER`, `GROQ_API_KEY` / `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`, `OLLAMA_HOST`, `OLLAMA_MODEL` | Razonamiento, tool calling, vision y transcripcion fallback |
| **Transporte Madrid (EMT)** | `DAVIS_EMT_CLIENT_ID`, `DAVIS_EMT_PASS_KEY` | Tiempos de bus en vivo via MobilityLabs |
| **GitHub** | `DAVIS_GITHUB_TOKEN` (o `GITHUB_TOKEN`), `GITHUB_WEBHOOK_SECRET` | Agente GitHub autonomo, repos privados y webhook `/api/webhook/github` |
| **API y Cifrado** | `API_TOKEN`, `MEMORY_ENCRYPTION_KEY`, `BACKUP_PASSPHRASE` / `DAVIS_BACKUP_KEY` | Autenticacion REST, cifrado de credenciales en memoria y backups AES-256-GCM |
| **Hogar y Red (Opcional)** | `DAVIS_HA_URL`, `DAVIS_HA_TOKEN`, `DAVIS_WOL_MAC`, `DAVIS_WOL_BROADCAST`, `DAVIS_QBIT_URL`, `DAVIS_QBIT_USER`, `DAVIS_QBIT_PASS` | Home Assistant, Wake-on-LAN y qBittorrent |

Guias detalladas paso a paso:
- [Guia completa de tokens y accesos por tenant](docs/guia-tokens-tenants.md)
- [Guia rapida de despliegue, GitHub Actions Secrets y configuracion por entorno](.github/TENANT_SETUP.md)

---

## License

MIT License. See [LICENSE](LICENSE) for details.
