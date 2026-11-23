'use strict';
// WhatsApp automático pela YCloud (coexistência): envio, limite, escolha do fornecedor e webhook assinado.
const bcrypt = require('bcryptjs');
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('palavra-passe-da-dona', 4);
process.env.SESSION_SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';
process.env.BASE_URL = 'http://localhost:3000';
process.env.NODE_ENV = 'test';
process.env.TRUST_PROXY = '';
process.env.ADMIN_PATH = '/gestao';
process.env.CALLMEBOT_APIKEY = '';
process.env.RESEND_API_KEY = '';
process.env.TWILIO_ACCOUNT_SID = '';
process.env.TWILIO_AUTH_TOKEN = '';
process.env.TWILIO_WHATSAPP_FROM = '';
process.env.YCLOUD_API_KEY = 'chave-ycloud-de-teste';
process.env.YCLOUD_WHATSAPP_FROM = '+351912000000';
process.env.YCLOUD_WEBHOOK_SECRET = 'segredo-do-webhook';

const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const clock = require('../src/lib/clock');
const ycloud = require('../src/notifiers/ycloudWhatsapp');
const whatsapp = require('../src/notifiers/waProvider');
const { testDb, at } = require('./helpers');

const NOW = at('2026-10-12', '08:00');
const mkCfg = (over = {}, templates = {}) => ({
  ycloud: { apiKey: 'chave-ycloud-de-teste', whatsappFrom: '+351912000000', webhookSecret: 's', monthlyLimit: 10, language: 'pt_PT', templates, ...over },
  twilio: { accountSid: '', authToken: '', whatsappFrom: '', monthlyLimit: 10, templates: {} },
});
const okFetch = () => {
  const calls = [];
  const fn = async (url, opts) => { calls.push({ url, opts, json: JSON.parse(opts.body) }); return { ok: true, status: 200, json: async () => ({ id: 'ycmsg1', status: 'accepted' }) }; };
  fn.calls = calls;
  return fn;
};
const sign = (body, secret = 'segredo-do-webhook', t = Math.floor(Date.now() / 1000)) =>
  `t=${t},s=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

test('envio: modelo aprovado com variáveis ou texto livre; chave no cabeçalho; só conta o que sai', async () => {
  const db = await testDb();
  const f = okFetch();
  let r = await ycloud.send(db, { phone: '913000111', kind: 'confirmed', variables: ['Ana', 'Salão', 'Corte', 'sexta, 16/10 às 10:00', 'https://x/marcacao/t'], body: 'texto', bookingId: 7 }, { now: NOW, cfg: mkCfg({}, { confirmed: 'marcacao_confirmada' }), fetchImpl: f });
  assert.deepEqual([r.status, r.id], ['sent', 'ycmsg1']);
  const c = f.calls[0];
  assert.equal(c.url, 'https://api.ycloud.com/v2/whatsapp/messages/sendDirectly');
  assert.equal(c.opts.headers['X-API-Key'], 'chave-ycloud-de-teste');
  assert.deepEqual([c.json.from, c.json.to, c.json.type], ['+351912000000', '+351913000111', 'template']);
  assert.deepEqual(c.json.template, {
    name: 'marcacao_confirmada', language: { code: 'pt_PT' },
    components: [{ type: 'body', parameters: ['Ana', 'Salão', 'Corte', 'sexta, 16/10 às 10:00', 'https://x/marcacao/t'].map((text) => ({ type: 'text', text })) }],
  });
  assert.match(c.json.externalId, /^salao-7-confirmed-\d+$/);

  // Sem modelo: texto livre
  r = await ycloud.send(db, { phone: '913000111', kind: 'reminder', variables: ['Ana'], body: 'Olá Ana! Lembrete.' }, { now: NOW, cfg: mkCfg(), fetchImpl: f });
  assert.equal(r.status, 'sent');
  assert.deepEqual([f.calls[1].json.type, f.calls[1].json.text, f.calls[1].json.template], ['text', { body: 'Olá Ana! Lembrete.' }, undefined]);
  assert.equal((await ycloud.usage(db, { now: NOW, cfg: mkCfg() })).used, 2);

  // Falhas: a YCloud recusa; a rede falha; sem telemóvel; sem chaves. Nada disto conta.
  const refuse = async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 'PARAM_INVALID', message: 'Modelo inexistente', whatsappApiError: { code: '132001' } } }) });
  const bad = await ycloud.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, { now: NOW, cfg: mkCfg(), fetchImpl: refuse });
  assert.equal(bad.status, 'failed');
  assert.match(bad.error, /PARAM_INVALID.*Modelo inexistente.*132001/);
  const down = await ycloud.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, { now: NOW, cfg: mkCfg(), fetchImpl: async () => { throw new Error('sem rede'); } });
  assert.deepEqual([down.status, down.error], ['failed', 'sem rede']);
  assert.equal((await ycloud.send(db, { phone: null, kind: 'reminder', body: 'x' }, { now: NOW, cfg: mkCfg(), fetchImpl: f })).status, 'no_phone');
  assert.equal((await ycloud.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, { now: NOW, cfg: mkCfg({ apiKey: '' }), fetchImpl: f })).status, 'disabled');
  assert.equal((await ycloud.usage(db, { now: NOW, cfg: mkCfg() })).used, 2);
});

test('limite do mês: avisa aos 90% e aos 100%, depois deixa de enviar', async () => {
  const db = await testDb();
  const f = okFetch();
  const alerts = [];
  const bodies = [];
  const notify = async (_d, p) => { alerts.push(p.title); bodies.push(p.body); };
  const cfg = mkCfg({ monthlyLimit: 10 });
  const out = [];
  for (let i = 0; i < 12; i++) out.push((await ycloud.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, { now: NOW, cfg, fetchImpl: f, notify })).status);
  assert.deepEqual(out, [...Array(10).fill('sent'), 'limit', 'limit']);
  assert.equal(f.calls.length, 10);
  assert.deepEqual(alerts, ['WhatsApp: perto do limite do mês', 'WhatsApp: limite do mês atingido']);
  assert.ok(bodies.every((b) => /upgrade do plano de mensagens/.test(b)), 'os dois avisos dizem como pedir mais mensagens');
});

test('escolha do fornecedor: a YCloud tem prioridade e mantém a app do telemóvel; sem chaves, desligado', () => {
  const tw = { twilio: { accountSid: 'AC', authToken: 't', whatsappFrom: '+351912', monthlyLimit: 5, templates: {} } };
  assert.equal(whatsapp.provider(mkCfg()), 'ycloud');
  assert.equal(whatsapp.keepsApp(mkCfg()), false, 'só pela API: o número sai da app, sem botões manuais');
  assert.equal(whatsapp.keepsApp(mkCfg({ coexistence: true })), true, 'em coexistência a app continua');
  assert.equal(whatsapp.provider({ ...mkCfg(), ...tw }), 'ycloud');
  assert.equal(whatsapp.provider(tw), 'twilio');
  assert.equal(whatsapp.keepsApp(tw), false);
  assert.equal(whatsapp.provider(mkCfg({ apiKey: '' })), null);
  assert.equal(whatsapp.isConfigured(mkCfg({ apiKey: '' })), false);
});

test('assinatura do webhook: aceita a certa; recusa corpo alterado, segredo errado, antiga ou mal formada', () => {
  const body = Buffer.from('{"id":"evt_1","type":"whatsapp.message.updated"}');
  const ok = (header, over = {}) => ycloud.validSignature({ secret: 'segredo-do-webhook', rawBody: body, header, ...over });
  assert.equal(ok(sign(body.toString())), true);
  assert.equal(ok(sign(`${body}x`)), false);
  assert.equal(ok(sign(body.toString(), 'outro-segredo')), false);
  assert.equal(ok(sign(body.toString(), 'segredo-do-webhook', Math.floor(Date.now() / 1000) - 600)), false);
  assert.equal(ok('t=abc,s=00'), false);
  assert.equal(ok(undefined), false);
  assert.equal(ok(sign(body.toString()), { secret: '' }), false);
});

test('webhook: só aceita pedidos assinados; uma falha de entrega fica registada, avisa as donas e conta uma vez', async () => {
  const db = await testDb();
  clock.setClock(NOW);
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  const post = (body, header) => fetch(`${host}/api/ycloud/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(header ? { 'YCloud-Signature': header } : {}) }, body });
  try {
    const event = JSON.stringify({
      id: 'evt_falha_1', type: 'whatsapp.message.updated', apiVersion: 'v2',
      whatsappMessage: { id: 'm1', status: 'failed', to: '+351913000111', externalId: 'salao-42-reminder-1', errorCode: '131026', errorMessage: 'Message undeliverable' },
    });
    assert.equal((await post(event)).status, 401);
    assert.equal((await post(event, sign(event, 'errado'))).status, 401);
    assert.equal((await post('{"x":1}', sign('{"x":1}'))).status, 400);

    assert.equal((await post(event, sign(event))).status, 204);
    const row = await db.get("SELECT kind, booking_id, recipient, status, error FROM notification_log WHERE kind = 'reminder_entrega'");
    assert.deepEqual([row.booking_id, row.recipient, row.status], [42, '913000111', 'failed']);
    assert.match(row.error, /131026/);

    // A YCloud repete o mesmo evento: não duplica
    assert.equal((await post(event, sign(event))).status, 204);
    assert.equal((await db.get("SELECT COUNT(*) AS n FROM notification_log WHERE kind = 'reminder_entrega'")).n, 1);

    // Mensagens enviadas à mão (sem o nosso externalId) e estados normais são ignorados
    const manual = JSON.stringify({ id: 'evt_2', type: 'whatsapp.message.updated', whatsappMessage: { status: 'failed', externalId: 'outro-1' } });
    const delivered = JSON.stringify({ id: 'evt_3', type: 'whatsapp.message.updated', whatsappMessage: { status: 'delivered', externalId: 'salao-1-review-1' } });
    assert.equal((await post(manual, sign(manual))).status, 204);
    assert.equal((await post(delivered, sign(delivered))).status, 204);
    assert.equal((await db.get("SELECT COUNT(*) AS n FROM notification_log WHERE status = 'failed'")).n, 1);
  } finally { server.close(); clock.resetClock(); }
});

test('handleEvent: avisa as donas com o número da cliente', async () => {
  const db = await testDb();
  const told = [];
  const r = await ycloud.handleEvent(db, {
    id: 'evt_9', type: 'whatsapp.message.updated',
    whatsappMessage: { status: 'failed', to: '+351913000222', externalId: 'salao-3-confirmed-9', errorCode: '131047', errorMessage: 'Fora da janela de 24 h' },
  }, { now: NOW, notify: async (_d, p) => { told.push(p); } });
  assert.equal(r.handled, true);
  assert.equal(told.length, 1);
  assert.equal(told[0].title, 'WhatsApp não entregue');
  assert.match(told[0].body, /913000222.*131047/);
});
