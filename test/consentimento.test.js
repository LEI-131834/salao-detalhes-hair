'use strict';
// Consentimento RGPD assinado no tablet: validação, texto guardado, retirar e rotas da gestão.
const bcrypt = require('bcryptjs');
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('palavra-passe-da-dona', 4);
process.env.SESSION_SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';
process.env.BASE_URL = 'http://localhost:3000';
process.env.NODE_ENV = 'test';
process.env.TRUST_PROXY = '';
process.env.ADMIN_PATH = '/gestao';
process.env.CALLMEBOT_APIKEY = '';
process.env.RESEND_API_KEY = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { createApp } = require('../src/app');
const clock = require('../src/lib/clock');
const consent = require('../src/services/consent');
const { testDb, at, expectHttp } = require('./helpers');

const NOW = at('2026-12-09', '10:00');
const LATER = at('2026-12-10', '10:00');
const KEY = 'p:910000111';

/** PNG verdadeiro (1x1, transparente), como o que o canvas do tablet produz. */
function tinyPng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 0, 0, 0, 0]))), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

async function withClient() {
  const db = await testDb();
  await db.run("INSERT INTO client_contacts (client_key, name, phone, email, birthday, source, created_at) VALUES (?, 'Marta Exemplo', '910000111', NULL, NULL, 'google', ?)", KEY, NOW.toISOString());
  return db;
}

test('consentimento: guarda o que foi autorizado, o nome e a assinatura; assinar de novo substitui', async () => {
  const db = await withClient();
  assert.equal(await consent.currentForKey(db, KEY), null);
  const sig = tinyPng();
  const k = await consent.sign(db, KEY, { name: '  Marta   Exemplo ', accepted: ['dados', 'fotos', 'inventada'], signature: sig }, NOW);
  assert.equal(k.signedName, 'Marta Exemplo');
  assert.equal(k.signedAt, NOW.toISOString());
  assert.deepEqual(k.options.map((o) => [o.id, o.accepted]), [['dados', true], ['saude', false], ['fotos', true], ['redes', false]]);
  // O texto exato que foi aceite fica guardado
  const row = await db.get('SELECT text FROM client_consents WHERE id = ?', k.id);
  const saved = JSON.parse(row.text);
  assert.equal(saved.options.length, 2);
  assert.match(saved.rights, /retirar qualquer autorização/);
  const img = await consent.signatureOf(db, k.id);
  assert.equal(img.clientKey, KEY);
  assert.equal(img.bytes.toString('base64'), sig.split(',')[1]);

  const k2 = await consent.sign(db, KEY, { name: 'Marta Exemplo', accepted: ['dados', 'saude'], signature: sig }, LATER);
  assert.notEqual(k2.id, k.id);
  assert.deepEqual((await consent.currentForKey(db, KEY)).options.filter((o) => o.accepted).map((o) => o.id), ['dados', 'saude']);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM client_consents WHERE client_key = ?', KEY)).n, 2, 'a assinatura antiga fica guardada como histórico');

  await consent.revoke(db, KEY, LATER);
  assert.equal(await consent.currentForKey(db, KEY), null);
});

test('consentimento: recusa sem nome, sem a autorização obrigatória ou sem assinatura válida', async () => {
  const db = await withClient();
  const sig = tinyPng();
  await expectHttp(() => consent.sign(db, KEY, { name: '', accepted: ['dados'], signature: sig }, NOW), 400);
  await expectHttp(() => consent.sign(db, KEY, { name: 'Marta', accepted: ['fotos'], signature: sig }, NOW), 400);
  await expectHttp(() => consent.sign(db, KEY, { name: 'Marta', accepted: ['dados'] }, NOW), 400);
  await expectHttp(() => consent.sign(db, KEY, { name: 'Marta', accepted: ['dados'], signature: `data:image/png;base64,${Buffer.alloc(200, 1).toString('base64')}` }, NOW), 400);
  await expectHttp(() => consent.sign(db, KEY, { name: 'Marta', accepted: ['dados'], signature: sig.replace('image/png', 'image/jpeg') }, NOW), 400);
  assert.equal(await consent.currentForKey(db, KEY), null);
});

test('consentimento: rotas da gestão (texto, assinar, ver a assinatura, retirar)', async () => {
  const db = await withClient();
  clock.setClock(NOW);
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, cookie, csrf } = {}) => fetch(host + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: host, ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  try {
    assert.equal((await call('/api/admin/consent-form')).status, 401, 'só com sessão iniciada');
    const login = await call('/api/admin/login', { method: 'POST', body: { password: 'palavra-passe-da-dona' } });
    const { csrfToken: csrf } = await login.json();
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const form = await (await call('/api/admin/consent-form', { cookie, csrf })).json();
    assert.equal(form.options[0].id, 'dados');
    assert.equal(form.options[0].required, true);

    const signed = await call(`/api/admin/clients/${encodeURIComponent(KEY)}/consent`, { method: 'POST', cookie, csrf, body: { name: 'Marta Exemplo', accepted: ['dados', 'saude'], signature: tinyPng() } });
    assert.equal(signed.status, 201);
    const { consent: k } = await signed.json();
    const { client } = await (await call(`/api/admin/clients/${encodeURIComponent(KEY)}`, { cookie, csrf })).json();
    assert.equal(client.consent.id, k.id);
    const img = await call(k.signatureUrl, { cookie, csrf });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal((await fetch(host + k.signatureUrl)).status, 401, 'a assinatura nunca é pública');

    assert.equal((await call(`/api/admin/clients/${encodeURIComponent(KEY)}/consent`, { method: 'DELETE', cookie, csrf })).status, 200);
    const after = await (await call(`/api/admin/clients/${encodeURIComponent(KEY)}`, { cookie, csrf })).json();
    assert.equal(after.client.consent, null);
  } finally {
    server.close();
    clock.resetClock?.();
  }
});
