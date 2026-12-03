import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import {
  classifyOutreachLeadReply,
  handleOutreachLeadReply,
  markOutreachPromoVideoSent,
  PROMO_VIDEO_FILENAME,
} from '../src/services/outreachReplyService.js';

test('classifyOutreachLeadReply distingue interes, negativa y autorrespuesta', () => {
  assert.deepEqual(classifyOutreachLeadReply('Sí, me interesa. ¿Cómo funciona?'), {
    isRejected: false,
    isAutoReply: false,
    isInterested: true,
  });
  assert.deepEqual(classifyOutreachLeadReply('¿Cuánto cuesta al mes?'), {
    isRejected: false,
    isAutoReply: false,
    isInterested: true,
  });
  assert.deepEqual(classifyOutreachLeadReply('No gracias, ya tenemos'), {
    isRejected: true,
    isAutoReply: false,
    isInterested: false,
  });
  assert.deepEqual(classifyOutreachLeadReply('Mensaje automático: estamos fuera de oficina hasta el lunes.'), {
    isRejected: false,
    isAutoReply: true,
    isInterested: false,
  });
});

test('handleOutreachLeadReply activa shouldSendVideo una sola vez por lead', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'davis-outreach-reply-'));
  const dbPath = path.join(tmpDir, 'outreach.db');
  const videoPath = path.join(tmpDir, PROMO_VIDEO_FILENAME);
  fs.writeFileSync(videoPath, 'fake-mp4-bytes');

  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      city TEXT,
      phone TEXT,
      phone_normalized TEXT,
      status TEXT,
      opted_out_at TEXT,
      opt_out_reason TEXT,
      reply_channel TEXT,
      reply_snippet TEXT,
      replied_at TEXT,
      next_followup_at TEXT,
      next_retry_at TEXT
    );
  `);
  db.prepare(`
    INSERT INTO leads (name, city, phone, phone_normalized, status)
    VALUES ('Barbería Centro', 'Madrid', '+34611223344', '34611223344', 'sent')
  `).run();
  db.close();

  const first = handleOutreachLeadReply('34611223344', 'Hola, sí me interesa ver cómo funciona', {
    outreachDbPath: dbPath,
    dataDir: tmpDir,
  });
  assert.equal(first.matched, true);
  assert.equal(first.isOptOut, false);
  assert.equal(first.isInterested, true);
  assert.equal(first.shouldSendVideo, true);
  assert.equal(first.videoPath, videoPath);

  assert.equal(markOutreachPromoVideoSent(first.lead.id, { outreachDbPath: dbPath }), true);

  // Segundo mensaje del mismo lead: NO debe reenviar el vídeo
  const second = handleOutreachLeadReply('34611223344', '¿Me puedes pasar precios?', {
    outreachDbPath: dbPath,
    dataDir: tmpDir,
  });
  assert.equal(second.matched, true);
  assert.equal(second.isInterested, true);
  assert.equal(second.shouldSendVideo, false);
  assert.equal(second.videoPath, null);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
