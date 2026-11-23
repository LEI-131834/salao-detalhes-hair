'use strict';
// WhatsApp automático pela Twilio: envio, limite mensal, avisos, email de reserva, resposta automática assinada.
const bcrypt = require('bcryptjs');
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('palavra-passe-da-dona', 4);
process.env.SESSION_SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';
process.env.BASE_URL = 'http://localhost:3000';
process.env.NODE_ENV = 'test';
process.env.TRUST_PROXY = '';
process.env.ADMIN_PATH = '/gestao';
process.env.CALLMEBOT_APIKEY = '';
process.env.RESEND_API_KEY = '';
process.env.TWILIO_ACCOUNT_SID = 'ACteste';
process.env.TWILIO_AUTH_TOKEN = 'segredo-twilio';
process.env.TWILIO_WHATSAPP_FROM = '+351912000000';

const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { config } = require('../src/config');
const clock = require('../src/lib/clock');
const bookings = require('../src/services/bookings');
const twilio = require('../src/notifiers/twilioWhatsapp');
const clientEmails = require('../src/jobs/clientEmails');
const { runReviewJob } = require('../src/jobs/reviewEmail');
const { testDb, at, serviceId } = require('./helpers');

const NOW = at('2026-10-12', '08:00');
const mkCfg = (over = {}, templates = {}) => ({
  twilio: { accountSid: 'ACteste', authToken: 'segredo-twilio', whatsappFrom: '+351912000000', monthlyLimit: 10, templates, autoReply: '', ...over },
});
const okFetch = () => {
  const calls = [];
  const fn = async (url, opts) => { calls.push({ url, opts, params: new URLSearchParams(String(opts.body)) }); return { ok: true, status: 201, json: async () => ({ sid: 'SM1' }) }; };
  fn.calls = calls;
  return fn;
};
const manual = (db, body) => bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', ...body }), { source: 'manual', now: NOW });

test('envio: usa o modelo aprovado (com as variáveis) ou texto livre; endereços e autenticação certos; só conta o que sai', async () => {
  const db = await testDb();
  const f = okFetch();
  // Com modelo
  let r = await twilio.send(db, { phone: '913000111', kind: 'confirmed', variables: ['Ana', 'Salão', 'Corte', 'sexta, 16/10 às 10:00', 'https://x/marcacao/t'], body: 'texto' }, { now: NOW, cfg: mkCfg({}, { confirmed: 'HX123' }), fetchImpl: f });
  assert.equal(r.status, 'sent');
  const c = f.calls[0];
  assert.match(c.url, /\/Accounts\/ACteste\/Messages\.json$/);
  assert.equal(c.opts.headers.Authorization, `Basic ${Buffer.from('ACteste:segredo-twilio').toString('base64')}`);
  assert.deepEqual([c.params.get('To'), c.params.get('From'), c.params.get('ContentSid')], ['whatsapp:+351913000111', 'whatsapp:+351912000000', 'HX123']);
  assert.deepEqual(JSON.parse(c.params.get('ContentVariables')), { 1: 'Ana', 2: 'Salão', 3: 'Corte', 4: 'sexta, 16/10 às 10:00', 5: 'https://x/marcacao/t' });
  assert.equal(c.params.get('Body'), null);
  // Sem modelo (ambiente de testes): texto livre; o sandbox usa o seu próprio número
  r = await twilio.send(db, { phone: '913000111', kind: 'reminder', variables: ['Ana'], body: 'Olá Ana! Lembrete.' }, { now: NOW, cfg: mkCfg({ whatsappFrom: 'whatsapp:+14155238886' }), fetchImpl: f });
  assert.equal(r.status, 'sent');
  assert.deepEqual([f.calls[1].params.get('Body'), f.calls[1].params.get('From'), f.calls[1].params.get('ContentSid')], ['Olá Ana! Lembrete.', 'whatsapp:+14155238886', null]);
  assert.equal((await twilio.usage(db, { now: NOW, cfg: mkCfg() })).used, 2);

  // Falhas: a Twilio recusa; a rede falha; sem telemóvel; sem chaves. Nada disto conta.
  const refuse = async () => ({ ok: false, status: 400, json: async () => ({ code: 63016, message: 'Fora da janela de 24 h' }) });
  const bad = await twilio.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, { now: NOW, cfg: mkCfg(), fetchImpl: refuse });
  assert.deepEqual([bad.status, bad.error], ['failed', '63016: Fora da janela de 24 h']);
  const down = await twilio.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, { now: NOW, cfg: mkCfg(), fetchImpl: async () => { throw new Error('sem rede'); } });
  assert.equal(down.status, 'failed');
  assert.equal((await twilio.send(db, { phone: '', kind: 'reminder', body: 'x' }, { now: NOW, cfg: mkCfg(), fetchImpl: f })).status, 'no_phone');
  assert.equal((await twilio.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, { now: NOW, cfg: { twilio: {} }, fetchImpl: f })).status, 'disabled');
  assert.equal(f.calls.length, 2, 'nada saiu nos casos acima');
  assert.equal((await twilio.usage(db, { now: NOW, cfg: mkCfg() })).used, 2);
});

test('limite do mês: avisa aos 90% e aos 100% (uma vez cada), depois deixa de enviar; no mês seguinte recomeça', async () => {
  const db = await testDb();
  const f = okFetch();
  const alerts = [];
  const opts = { now: NOW, cfg: mkCfg({ monthlyLimit: 10 }), fetchImpl: f, notify: async (_db, p) => { alerts.push(p.title); } };
  const go = () => twilio.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, opts);
  for (let i = 1; i <= 8; i++) assert.equal((await go()).status, 'sent', `n.º ${i}`);
  assert.deepEqual(alerts, []);
  assert.equal((await go()).status, 'sent'); // 9.ª = 90%
  assert.deepEqual(alerts, ['WhatsApp: perto do limite do mês']);
  assert.equal((await go()).status, 'sent'); // 10.ª = limite
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1], 'WhatsApp: limite do mês atingido');
  assert.equal((await go()).status, 'limit');
  assert.equal((await go()).status, 'limit');
  assert.equal(f.calls.length, 10, 'depois do limite não sai nada');
  assert.equal(alerts.length, 2, 'cada aviso só uma vez');
  const u = await twilio.usage(db, { now: NOW, cfg: mkCfg({ monthlyLimit: 10 }) });
  assert.deepEqual([u.used, u.limit, u.left, u.month], [10, 10, 0, '2026-10']);
  // No mês seguinte o contador volta a zero
  const next = at('2026-11-02', '10:00');
  assert.equal((await twilio.usage(db, { now: next, cfg: mkCfg({ monthlyLimit: 10 }) })).used, 0);
  assert.equal((await twilio.send(db, { phone: '913000111', kind: 'reminder', body: 'x' }, { ...opts, now: next })).status, 'sent');
  // E o último dia do mês (hora de Lisboa) ainda conta para o mês certo
  assert.equal(twilio.monthBounds(at('2026-10-31', '23:30')).ym, '2026-10');
});

test('com o WhatsApp ligado: a confirmação e o lembrete saem por WhatsApp; se falhar, acabar o limite ou não houver telemóvel, vai por email', async () => {
  const db = await testDb();
  const wa = (status, log) => ({ enabled: true, send: async (_db, m) => { log.push(m); return { status }; } });
  const mail = () => { const m = []; const fn = async (x) => { m.push(x); return { status: 'sent' }; }; fn.sent = m; return fn; };

  // Confirmação: WhatsApp enviado, sem email
  const row = await manual(db, { name: 'Ana Dias', phone: '913000111', email: 'ana@example.com' });
  let log = []; let em = mail();
  assert.equal(await clientEmails.sendConfirmation(db, row, { sendEmail: em, whatsApp: wa('sent', log) }), true);
  assert.deepEqual([log.length, em.sent.length, log[0].kind, log[0].phone], [1, 0, 'confirmed', '913000111']);
  assert.match(log[0].body, /^Olá Ana! A sua marcação na .* está confirmada: Corte, .* às 10:00\. Ver, alterar ou cancelar: http/);
  assert.equal(log[0].variables.length, 5);
  // Pedido por aceitar: modelo "received"
  log = [];
  await clientEmails.sendConfirmation(db, { ...row, approval: 'pending' }, { sendEmail: mail(), whatsApp: wa('sent', log) });
  assert.equal(log[0].kind, 'received');
  // Limite ou falha: email de reserva
  for (const status of ['limit', 'failed']) {
    log = []; em = mail();
    assert.equal(await clientEmails.sendConfirmation(db, row, { sendEmail: em, whatsApp: wa(status, log) }), true);
    assert.deepEqual([log.length, em.sent.length], [1, 1], status);
  }
  // Sem email e com WhatsApp: sai; sem email e sem WhatsApp: não há por onde avisar
  const onlyPhone = await manual(db, { name: 'So Telefone', phone: '913000222', time: '11:00' });
  log = []; em = mail();
  assert.equal(await clientEmails.sendConfirmation(db, onlyPhone, { sendEmail: em, whatsApp: wa('sent', log) }), true);
  assert.deepEqual([log.length, em.sent.length], [1, 0]);
  assert.equal(await clientEmails.sendConfirmation(db, onlyPhone, { sendEmail: em, whatsApp: { enabled: false, send: async () => ({ status: 'disabled' }) } }), false);
  assert.equal(await clientEmails.sendConfirmation(db, onlyPhone, { sendEmail: em, whatsApp: wa('failed', []) }), false, 'WhatsApp falhou e não há email');
  // Desligado: tudo como antes (só email)
  em = mail(); log = [];
  assert.equal(await clientEmails.sendConfirmation(db, row, { sendEmail: em, whatsApp: { enabled: false, send: async (...a) => { log.push(a); return { status: 'sent' }; } } }), true);
  assert.deepEqual([log.length, em.sent.length], [0, 1]);

  // Cancelada pelo salão: modelo "cancelled", só se a hora ainda não passou
  clock.setClock(NOW);
  try {
    log = []; em = mail();
    assert.equal(await clientEmails.sendCancelled(db, { ...row, status: 'cancelled', approval: 'declined' }, { sendEmail: em, whatsApp: wa('sent', log) }), true);
    assert.deepEqual([log[0].kind, em.sent.length], ['cancelled', 0]);
  } finally { clock.resetClock(); }

  // Lembrete: a cliente que só tem telemóvel também recebe, por WhatsApp
  const day = await manual(db, { name: 'Lembrar Me', phone: '913000333', date: '2026-10-14', time: '15:00' });
  log = []; em = mail();
  const stats = await clientEmails.runReminderJob({ db, now: at('2026-10-13', '16:00'), sendEmail: em, whatsApp: wa('sent', log) });
  assert.deepEqual([stats.sent, em.sent.length], [1, 0]);
  assert.deepEqual([log[0].kind, log[0].phone], ['reminder', '913000333']);
  assert.equal((await db.get('SELECT reminder_sent FROM bookings WHERE id = ?', day.id)).reminder_sent, 1);
});

test('pedido de avaliação no Google: por WhatsApp; sem email e sem WhatsApp não gasta o pedido', async () => {
  const db = await testDb();
  const cfg = { ...config, googleReviewUrl: 'https://g.page/r/abc/review', isProduction: false };
  const done = at('2026-10-16', '15:00');
  const row = await manual(db, { name: 'Rita Sá', phone: '913000444' });
  const log = [];
  const em = []; const sendEmail = async (x) => { em.push(x); return { status: 'sent' }; };
  const stats = await runReviewJob({ db, now: done, cfg, sendEmail, whatsApp: { enabled: true, send: async (_d, m) => { log.push(m); return { status: 'sent' }; } } });
  assert.equal(stats.sent, 1);
  assert.deepEqual([log[0].kind, log[0].variables[2], em.length], ['review', 'https://g.page/r/abc/review', 0]);
  assert.equal((await db.get('SELECT review_email_status FROM bookings WHERE id = ?', row.id)).review_email_status, 'sent_whatsapp');

  // Outra cliente, só com telemóvel, e o WhatsApp desligado: nem sequer é candidata
  const other = await manual(db, { name: 'Sem Meios', phone: '913000555', time: '11:00' });
  const s2 = await runReviewJob({ db, now: at('2026-10-16', '16:00'), cfg, sendEmail, whatsApp: { enabled: false, send: async () => ({ status: 'disabled' }) } });
  assert.equal(s2.sent, 0);
  assert.equal((await db.get('SELECT review_email_sent FROM bookings WHERE id = ?', other.id)).review_email_sent, 0, 'continua à espera');

  // "Pedir por WhatsApp" (à mão) ligado: o automático não envia e a cliente fica na lista para o botão
  const hand = await manual(db, { name: 'Pede Mao', phone: '913000666', time: '12:00' });
  const sent3 = [];
  const s3 = await runReviewJob({ db, now: at('2026-10-16', '17:00'), cfg: { ...cfg, manualWhatsappReviews: true }, sendEmail, whatsApp: { enabled: true, send: async (_d, m) => { sent3.push(m); return { status: 'sent' }; } } });
  assert.deepEqual([s3.sent, sent3.length], [0, 0], 'não gasta mensagens do plano');
  assert.equal((await db.get('SELECT review_email_sent FROM bookings WHERE id = ?', hand.id)).review_email_sent, 0);
  const pending = await bookings.listPendingReviewRequests(db, at('2026-10-16', '17:00'));
  assert.ok(pending.some((b) => b.id === hand.id), 'aparece em "Por pedir avaliação"');
});

test('validar a assinatura da Twilio (HMAC-SHA1 do endereço + parâmetros ordenados)', () => {
  const url = 'https://salao.example/api/twilio/whatsapp';
  const params = { From: 'whatsapp:+351913000111', Body: 'Olá', To: 'whatsapp:+351912000000' };
  const sig = crypto.createHmac('sha1', 'tok').update(url + 'BodyOláFromwhatsapp:+351913000111Towhatsapp:+351912000000').digest('base64');
  assert.equal(twilio.validSignature({ authToken: 'tok', url, params, signature: sig }), true);
  assert.equal(twilio.validSignature({ authToken: 'outro', url, params, signature: sig }), false);
  assert.equal(twilio.validSignature({ authToken: 'tok', url: url + '/x', params, signature: sig }), false);
  assert.equal(twilio.validSignature({ authToken: 'tok', url, params: { ...params, Body: 'Olá!' }, signature: sig }), false);
  assert.equal(twilio.validSignature({ authToken: 'tok', url, params, signature: undefined }), false);
  assert.equal(twilio.validSignature({ authToken: 'tok', url, params, signature: 'curta' }), false);
});

test('rotas: resposta automática só a pedidos assinados; estado do mês na gestão; WhatsApp manual desligado', async () => {
  const db = await testDb();
  clock.setClock(NOW);
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const form = { From: 'whatsapp:+351913000111', To: 'whatsapp:+351912000000', Body: 'Posso mudar a hora?' };
    const sign = (url, p) => crypto.createHmac('sha1', config.twilio.authToken).update(url + Object.keys(p).sort().map((k) => k + p[k]).join('')).digest('base64');
    const post = (extra = {}) => fetch(`${base}/api/twilio/whatsapp`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...extra }, body: new URLSearchParams(form),
    });
    // Sem assinatura ou com uma errada: recusado
    assert.equal((await post()).status, 403);
    assert.equal((await post({ 'X-Twilio-Signature': 'falsa' })).status, 403);
    // Assinado (o endereço é o BASE_URL público)
    const ok = await post({ 'X-Twilio-Signature': sign(`${config.baseUrl}/api/twilio/whatsapp`, form) });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /text\/xml/);
    const xml = await ok.text();
    assert.match(xml, /<Response><Message>.*Este número só envia avisos automáticos.*ligue ou envie um SMS.*<\/Message><\/Response>/);

    // A configuração pública avisa que o WhatsApp automático está ligado (a interface esconde o manual)
    assert.equal((await (await fetch(`${base}/api/config`)).json()).features.autoWhatsapp, true);
    // Estado do mês, só com sessão
    assert.equal((await fetch(`${base}/api/admin/whatsapp-status`)).status, 401);
    const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ password: 'palavra-passe-da-dona' }) });
    const data = await login.json();
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const st = await (await fetch(`${base}/api/admin/whatsapp-status`, { headers: { Cookie: cookie } })).json();
    assert.deepEqual([st.configured, st.used, st.limit, st.month], [true, 0, 300, '2026-10']);
    assert.ok(data.csrfToken);
  } finally {
    server.close();
    clock.resetClock();
  }
});
