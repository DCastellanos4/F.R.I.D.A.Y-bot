import './setup_aislamiento.mjs';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleApiRequest } from '../../api.js';
import {
  drenarColaAlertas,
  ejecutarWatchdogsSector2,
  setMockSocket
} from '../../whatsappBot.js';
import { herramientasFerralith } from '../../src/core/tools.js';
import {
  seleccionarHerramientasPorIntencion
} from '../../src/core/ferralithAgent.js';
import {
  enqueueAlert,
  drainAlerts,
  clearQueue,
  getQueueLength,
  DEFAULT_QUEUE_FILE
} from '../../src/services/alertQueueService.js';
import {
  requestExecution,
  confirmAndExecute,
  clearPendingExecutions
} from '../../src/system/bashConsoleService.js';
import {
  generatePassword,
  generatePin,
  generateToken,
  generateCryptoKey,
  saveCredentialToMemory
} from '../../src/services/cryptoGeneratorService.js';
import { inspectContainers } from '../../src/monitors/dockerMonitorService.js';
import { checkDiskUsage } from '../../src/system/diskStorageService.js';
import { readNetworkBytes } from '../../src/monitors/networkMonitorService.js';
import { checkCertificateExpiry } from '../../src/monitors/sslMonitorService.js';
import { getTunnelStatus, startTunnel, stopTunnel } from '../../src/system/tunnelManagerService.js';
import { createEncryptedBackup, DAVBAK_MAGIC } from '../../src/system/backupService.js';

import {
  TEST_WEBHOOK_SECRET,
  GITHUB_PAYLOADS,
  createValidSignatureHeader,
  createInvalidSignatureHeader
} from './fixtures/githubWebhookFixtures.js';
import { assertNoEmojis } from './helpers/s2Validators.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEST_DATA_DIR = path.resolve(__dirname, '..', '..', 'data');
const TEST_QUEUE_FILE = path.resolve(TEST_DATA_DIR, 'test_alerts_queue_integration.json');

describe('Sector 2 - Master Integration Test Suite', () => {
  beforeEach(() => {
    process.env.GITHUB_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    clearPendingExecutions();
    clearQueue({ queuePath: DEFAULT_QUEUE_FILE });
  });

  afterEach(() => {
    clearPendingExecutions();
    clearQueue({ queuePath: DEFAULT_QUEUE_FILE });
    setMockSocket(null);
  });

  describe('Part 1: REST API & GitHub Webhook Integration', () => {
    let testServer;
    let serverUrl;

    beforeEach(async () => {
      process.env.GITHUB_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
      testServer = http.createServer(handleApiRequest);
      await new Promise((resolve) => {
        testServer.listen(0, '127.0.0.1', () => {
          const port = testServer.address().port;
          serverUrl = `http://127.0.0.1:${port}`;
          resolve();
        });
      });
    });

    afterEach(async () => {
      await new Promise((resolve) => testServer.close(resolve));
    });

    it('should reject unauthenticated POST /api/webhook/github with HTTP 401 Unauthorized', async () => {
      const payload = JSON.stringify(GITHUB_PAYLOADS.workflowFailed);
      const res = await fetch(`${serverUrl}/api/webhook/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: payload
      });

      assert.strictEqual(res.status, 401);
      const json = await res.json();
      assert.strictEqual(json.ok, false);
      assert.strictEqual(json.error, 'Unauthorized');
      assertNoEmojis(json);
    });

    it('should reject POST /api/webhook/github with corrupted HMAC signature header with HTTP 401', async () => {
      const payload = JSON.stringify(GITHUB_PAYLOADS.workflowFailed);
      const invalidHeader = createInvalidSignatureHeader(payload, TEST_WEBHOOK_SECRET);

      const res = await fetch(`${serverUrl}/api/webhook/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': invalidHeader
        },
        body: payload
      });

      assert.strictEqual(res.status, 401);
      const json = await res.json();
      assert.strictEqual(json.ok, false);
      assert.strictEqual(json.error, 'Unauthorized');
      assertNoEmojis(json);
    });

    it('should reject malformed JSON with HTTP 400 even if signature header is verified', async () => {
      const invalidBody = 'this-is-not-valid-json';
      const validHeader = createValidSignatureHeader(invalidBody, TEST_WEBHOOK_SECRET);

      const res = await fetch(`${serverUrl}/api/webhook/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': validHeader
        },
        body: invalidBody
      });

      assert.strictEqual(res.status, 400);
      const json = await res.json();
      assert.strictEqual(json.ok, false);
      assert.strictEqual(json.error, 'Invalid JSON payload');
      assertNoEmojis(json);
    });

    it('should accept valid signature and enqueue failure alert into alertQueue on CI failure', async () => {
      const payload = JSON.stringify(GITHUB_PAYLOADS.workflowFailed);
      const validHeader = createValidSignatureHeader(payload, TEST_WEBHOOK_SECRET);

      const res = await fetch(`${serverUrl}/api/webhook/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': validHeader
        },
        body: payload
      });

      assert.strictEqual(res.status, 200);
      const json = await res.json();
      assert.strictEqual(json.ok, true);
      assert.ok(typeof json.alert === 'string');
      assert.ok(json.alert.includes('davidcastellanos/jarvis'));
      assert.ok(json.alert.includes('main'));
      assertNoEmojis(json);

      // Verify alert was enqueued into alertQueue
      const queuedAlerts = drainAlerts();
      assert.strictEqual(queuedAlerts.length, 1);
      const alert = queuedAlerts[0];
      assert.strictEqual(alert.priority, 'urgent');
      assert.ok(alert.details.includes('davidcastellanos/jarvis'));
      assertNoEmojis(alert);
    });

    it('should accept valid signature on successful workflow run without enqueuing alerts', async () => {
      const payload = JSON.stringify(GITHUB_PAYLOADS.workflowSucceeded);
      const validHeader = createValidSignatureHeader(payload, TEST_WEBHOOK_SECRET);

      const res = await fetch(`${serverUrl}/api/webhook/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': validHeader
        },
        body: payload
      });

      assert.strictEqual(res.status, 200);
      const json = await res.json();
      assert.strictEqual(json.ok, true);
      assert.strictEqual(json.alert, null);
      assertNoEmojis(json);

      const queuedAlerts = drainAlerts();
      assert.strictEqual(queuedAlerts.length, 0);
    });
  });

  describe('Part 1b: REST API Token Authentication', () => {
    let testServer;
    let serverUrl;

    beforeEach(async () => {
      delete process.env.API_TOKEN;
      testServer = http.createServer(handleApiRequest);
      await new Promise((resolve) => {
        testServer.listen(0, '127.0.0.1', () => {
          serverUrl = `http://127.0.0.1:${testServer.address().port}`;
          resolve();
        });
      });
    });

    afterEach(async () => {
      delete process.env.API_TOKEN;
      await new Promise((resolve) => testServer.close(resolve));
    });

    it('should fail closed with HTTP 503 on protected endpoints when API_TOKEN is not configured', async () => {
      const res = await fetch(`${serverUrl}/api/salud`);
      assert.strictEqual(res.status, 503);
      const json = await res.json();
      assert.strictEqual(json.ok, false);
      assertNoEmojis(json);
    });

    it('should reject requests without a valid token with HTTP 401', async () => {
      process.env.API_TOKEN = 'test_api_token_fixture';
      const res = await fetch(`${serverUrl}/api/salud`);
      assert.strictEqual(res.status, 401);
      const resBad = await fetch(`${serverUrl}/api/salud`, {
        headers: { Authorization: 'Bearer token_incorrecto' }
      });
      assert.strictEqual(resBad.status, 401);
    });

    it('should accept requests with a valid Bearer token', async () => {
      process.env.API_TOKEN = 'test_api_token_fixture';
      const res = await fetch(`${serverUrl}/api/salud`, {
        headers: { Authorization: 'Bearer test_api_token_fixture' }
      });
      assert.strictEqual(res.status, 200);
      const json = await res.json();
      assert.strictEqual(json.ok, true);
      assertNoEmojis(json);
    });

    it('should keep the GitHub webhook on HMAC signature instead of the API token', async () => {
      process.env.API_TOKEN = 'test_api_token_fixture';
      process.env.GITHUB_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
      const payload = JSON.stringify(GITHUB_PAYLOADS.workflowSucceeded);
      const validHeader = createValidSignatureHeader(payload, TEST_WEBHOOK_SECRET);
      const res = await fetch(`${serverUrl}/api/webhook/github`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': validHeader },
        body: payload
      });
      assert.strictEqual(res.status, 200);
    });

    it('should return HTTP 503 on the webhook when GITHUB_WEBHOOK_SECRET is not configured', async () => {
      delete process.env.GITHUB_WEBHOOK_SECRET;
      const res = await fetch(`${serverUrl}/api/webhook/github`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      assert.strictEqual(res.status, 503);
    });
  });

  describe('Part 2: WhatsApp Bot Watchdogs & Alert Draining', () => {
    it('should drain alerts from alertQueue and dispatch formatted zero-emoji messages to David', async () => {
      const sentMessages = [];
      const mockSock = {
        sendMessage: async (jid, payload) => {
          sentMessages.push({ jid, payload });
          return { key: { id: 'msg_test_123' } };
        }
      };

      setMockSocket(mockSock);

      // Enqueue two alerts
      enqueueAlert({
        title: 'Fallo critico en contenedor Docker',
        details: 'Contenedor jarvis-db salio con codigo 137 (OOMKilled)',
        priority: 'urgent'
      });

      enqueueAlert({
        title: 'Intrusion detectada por Fail2ban',
        details: 'IP 198.51.100.44 bloqueada en jail sshd',
        priority: 'high'
      });

      assert.strictEqual(getQueueLength(), 2);

      const drained = await drenarColaAlertas();
      assert.strictEqual(drained.length, 2);
      assert.strictEqual(getQueueLength(), 0);

      assert.strictEqual(sentMessages.length, 2);
      for (const msg of sentMessages) {
        assert.ok(typeof msg.payload.text === 'string');
        assertNoEmojis(msg.payload.text);
      }

      assert.ok(sentMessages[0].payload.text.includes('Fallo critico en contenedor Docker'));
      assert.ok(sentMessages[1].payload.text.includes('Intrusion detectada por Fail2ban'));
    });

    it('should execute Sector 2 watchdogs pass without unhandled errors', async () => {
      const results = await ejecutarWatchdogsSector2({
        diskDeps: {
          mountPath: '/',
          statfsSync: () => ({ bsize: 4096, blocks: 1000000, bavail: 500000, bfree: 500000 })
        },
        netDeps: {
          procNetDevContent: 'Inter-| Receive | Transmit\n eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0'
        }
      });

      assert.ok(typeof results === 'object');
      assert.ok('docker' in results);
      assert.ok('disco' in results);
      assert.ok('fail2ban' in results);
      assert.ok('red' in results);
      assertNoEmojis(results);
    });
  });

  describe('Part 3: Cognitive Reasoning Engine Tool Registry', () => {
    it('should register all 6 Sector 2 tools in herramientasFerralith with valid schemas and zero emojis', () => {
      const requiredTools = [
        'execute_bash_command',
        'generate_crypto_credential',
        'get_infrastructure_status',
        'manage_tunnel',
        'trigger_encrypted_backup'
      ];

      for (const toolName of requiredTools) {
        const found = herramientasFerralith.find((h) => h.function.name === toolName);
        assert.ok(found, `Tool ${toolName} must be registered in herramientasFerralith`);
        assert.strictEqual(found.type, 'function');
        assert.ok(typeof found.function.description === 'string');
        assert.ok(found.function.description.length > 10);
        assert.ok(typeof found.function.parameters === 'object');
        assertNoEmojis(found);
      }
    });

    it('should NOT register confirm_bash_otp: el modelo nunca puede confirmar sus propios comandos criticos', () => {
      const found = herramientasFerralith.find((h) => h.function.name === 'confirm_bash_otp');
      assert.strictEqual(found, undefined);
    });
  });

  describe('Part 4: Intent Router Precision (seleccionarHerramientasPorIntencion)', () => {
    it('should select execute_bash_command for bash terminal queries', () => {
      const queries = [
        'ejecuta uptime en la terminal',
        'lanza el comando df -h en la consola',
        'revisa el estado de pm2 status'
      ];

      for (const q of queries) {
        const tools = seleccionarHerramientasPorIntencion(q);
        const names = tools.map((t) => t.function.name);
        assert.ok(
          names.includes('execute_bash_command'),
          `Query "${q}" should route to bash tools, got: ${names.join(', ')}`
        );
        assert.ok(
          !names.includes('confirm_bash_otp'),
          'El LLM nunca debe recibir la herramienta de confirmacion OTP'
        );
        assertNoEmojis(tools);
      }
    });

    it('should select generate_crypto_credential for password, token, and PIN generation queries', () => {
      const queries = [
        'genera una contrasena segura de 24 caracteres',
        'crea un pin de 6 digitos',
        'dame un token criptografico aleatorio',
        'necesito una clave criptografica de alta entropia'
      ];

      for (const q of queries) {
        const tools = seleccionarHerramientasPorIntencion(q);
        const names = tools.map((t) => t.function.name);
        assert.ok(
          names.includes('generate_crypto_credential'),
          `Query "${q}" should route to generate_crypto_credential, got: ${names.join(', ')}`
        );
        assertNoEmojis(tools);
      }
    });

    it('should select get_infrastructure_status for Docker, disk, and network queries', () => {
      const queries = [
        'como estan los contenedores docker',
        'revisa el espacio en disco duro',
        'como va el trafico de red y ancho de banda',
        'inspecciona el certificado ssl del servidor'
      ];

      for (const q of queries) {
        const tools = seleccionarHerramientasPorIntencion(q);
        const names = tools.map((t) => t.function.name);
        assert.ok(
          names.includes('get_infrastructure_status'),
          `Query "${q}" should route to get_infrastructure_status, got: ${names.join(', ')}`
        );
        assertNoEmojis(tools);
      }
    });

    it('should select manage_tunnel for Cloudflare and Tailscale tunnel queries', () => {
      const queries = [
        'como esta el tunel de cloudflare',
        'abrir tunel tailscale',
        'iniciar tunel cloudflared',
        'estado del tunel seguro'
      ];

      for (const q of queries) {
        const tools = seleccionarHerramientasPorIntencion(q);
        const names = tools.map((t) => t.function.name);
        assert.ok(
          names.includes('manage_tunnel'),
          `Query "${q}" should route to manage_tunnel, got: ${names.join(', ')}`
        );
        assertNoEmojis(tools);
      }
    });

    it('should select trigger_encrypted_backup for backup and restore queries', () => {
      const queries = [
        'haz un backup cifrado del sistema',
        'crear copia de seguridad davbak',
        'genera un respaldo cifrado inmediato'
      ];

      for (const q of queries) {
        const tools = seleccionarHerramientasPorIntencion(q);
        const names = tools.map((t) => t.function.name);
        assert.ok(
          names.includes('trigger_encrypted_backup'),
          `Query "${q}" should route to trigger_encrypted_backup, got: ${names.join(', ')}`
        );
        assertNoEmojis(tools);
      }
    });

    it('should prune all tools for pure conversational chit-chat queries', () => {
      const chitChat = [
        'hola jarvis',
        'buenos dias',
        'muchas gracias por todo',
        'que tal estas hoy'
      ];

      for (const q of chitChat) {
        const tools = seleccionarHerramientasPorIntencion(q);
        assert.strictEqual(
          tools.length,
          0,
          `Chit-chat query "${q}" should prune all tools, but got ${tools.length}`
        );
      }
    });
  });

  describe('Part 5: Sector 2 Services Execution Pipeline', () => {
    it('should execute safe bash command immediately without 2FA prompt', async () => {
      // Runner FALSO inyectado: un test NUNCA ejecuta comandos reales del
      // anfitrion (8 nov 2026: esta misma prueba lanzo 'pm2 restart
      // jarvis-api' real en la puerta del VPS y reinicio produccion).
      const ejecutados = [];
      const runnerFalso = async (cmd) => {
        ejecutados.push(cmd);
        return { exitCode: 0, stdout: 'salida-falsa-aislada', stderr: '' };
      };
      const res = await requestExecution('uptime', { runner: runnerFalso });
      assert.strictEqual(res.status, 'EXECUTED');
      assert.strictEqual(typeof res.stdout, 'string');
      assert.deepStrictEqual(ejecutados, ['uptime'], 'solo pasa por el runner inyectado');
      assertNoEmojis(res);
    });

    it('should require 6-digit OTP for critical bash command and execute upon confirmation', async () => {
      const ejecutados = [];
      const runnerFalso = async (cmd) => {
        ejecutados.push(cmd);
        return { exitCode: 0, stdout: 'salida-falsa-aislada', stderr: '' };
      };
      let deliveredPayload = null;
      const requestRes = await requestExecution('pm2 restart jarvis-api', {
        runner: runnerFalso,
        otpGenerator: () => '483920',
        otpDelivery: async (payload) => { deliveredPayload = payload; }
      });
      assert.strictEqual(requestRes.status, 'OTP_REQUIRED');
      // El codigo OTP jamas viaja en el resultado que veria el LLM
      assert.strictEqual(requestRes.otpCode, undefined);
      assert.strictEqual(typeof requestRes.commandId, 'string');
      assert.ok(deliveredPayload);
      assert.strictEqual(deliveredPayload.otpCode, '483920');
      assertNoEmojis(requestRes);

      // Confirm with the OTP delivered through the direct channel
      const confirmRes = await confirmAndExecute(requestRes.commandId, deliveredPayload.otpCode, { runner: runnerFalso });
      assert.strictEqual(confirmRes.status, 'EXECUTED');
      assert.strictEqual(confirmRes.command, 'pm2 restart jarvis-api');
      // Todo lo ejecutado paso por el runner falso; nada toco el anfitrion.
      assert.ok(ejecutados.length > 0 && ejecutados.every((c) => typeof c === 'string'));
      assertNoEmojis(confirmRes);
    });

    it('should generate high-entropy password and save to Second Brain strictly under clave category', async () => {
      const pwd = generatePassword(20, { detailed: true });
      assert.strictEqual(pwd.password.length, 20);
      assert.ok(pwd.entropy >= 100);
      assertNoEmojis(pwd);

      process.env.MEMORY_ENCRYPTION_KEY = 'test_memory_key_integration';
      const memRes = await saveCredentialToMemory('Test VPS Server Root', pwd.password, 'Credencial de prueba');
      delete process.env.MEMORY_ENCRYPTION_KEY;
      assert.strictEqual(memRes.ok, true);
      assert.strictEqual(memRes.category, 'clave');
      assertNoEmojis(memRes);
    });

    it('should create valid authenticated AES-256-GCM DAVBAK01 backup container', async () => {
      const backupResult = await createEncryptedBackup({
        passphrase: 'test_integration_master_passphrase',
        writeToDisk: false
      });

      assert.ok(backupResult.sizeBytes > 52);
      assert.strictEqual(typeof backupResult.sha256, 'string');
      assert.strictEqual(backupResult.sha256.length, 64);
      assert.strictEqual(DAVBAK_MAGIC.toString('ascii'), 'DAVBAK01');
      assertNoEmojis(backupResult);
    });
  });
});
