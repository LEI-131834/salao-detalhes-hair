'use strict';
// Aceitar ou recusar marcações do site: com a opção ligada, as marcações online ficam "por aceitar"
// (o horário fica guardado) até a profissional aceitar (WhatsApp de confirmação) ou recusar
// (WhatsApp de recusa e o horário volta a ficar livre).
const bcrypt = require('bcryptjs');
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('palavra-passe-teste', 4);
process.env.SESSION_SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';
process.env.BASE_URL = 'http://localhost:3000';
process.env.NODE_ENV = 'test';
process.env.TRUST_PROXY = '';
process.env.CALLMEBOT_APIKEY = '';
process.env.RESEND_API_KEY = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const clock = require('../src/lib/clock');
const { runReviewJob } = require('../src/jobs/reviewEmail');
const { testDb, at, onlineInput } = require('./helpers');

const FRIDAY = '2026-10-16';
let server, base, H, db;

test.before(async () => {
  db = await testDb();
  clock.setClock(at('2026-10-12', '10:00'));
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await req('/api/admin/login', { method: 'POST', body: { password: 'palavra-passe-teste' } });
  const cookie = login.headers.getSetCookie().find((c) => c.startsWith('bb_sid=')).split(';')[0];
  H = { Cookie: cookie, 'X-CSRF-Token': (await login.json()).csrfToken };
});
test.after(() => { server.close(); clock.resetClock(); });

function req(path, { method = 'GET', body, headers = {} } = {}) {
  return fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: body ? JSON.stringify(body) : undefined,
  });
}
const admin = (path, opts = {}) => req(path, { ...opts, headers: { ...H, ...(opts.headers || {}) } });
const book = (time, extra = {}) => req('/api/bookings', { method: 'POST', body: { ...onlineInput(db, { date: FRIDAY, time, ...extra }), consent: true } });
const slots = async () => (await (await req(`/api/availability/slots?serviceId=${onlineInput(db).serviceId}&date=${FRIDAY}`)).json()).slots;

test('ligar a opção: a marcação online fica por aceitar, não vai para o calendário antes de aceite', async () => {
  let r = await admin('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: true } });
  assert.deepEqual(await r.json(), { enabled: true });
  assert.equal((await (await req('/api/config')).json()).requireApproval, true);

  r = await book('10:00');
  assert.equal(r.status, 201);
  const { booking, calendar } = await r.json();
  assert.equal(booking.pending, true);
  assert.equal(calendar, null, 'um pedido por aceitar ainda não vai para o calendário');
  const { public_token: token } = await db.get('SELECT public_token FROM bookings WHERE id = ?', booking.id);
  assert.equal((await req(`/api/calendar/${token}.ics`)).status, 404, 'nem o .ics existe antes de aceitar');
  assert.ok((await slots()).includes('10:00'), 'modo de pedidos: as clientes não veem a agenda, a hora continua a aparecer');

  const list = await (await admin('/api/admin/approvals')).json();
  assert.equal(list.enabled, true);
  const p = list.pending.find((x) => x.id === booking.id);
  assert.ok(p && p.pending && p.approval === 'pending');
  assert.match(decodeURIComponent(p.whatsapp.confirm), /está confirmada/);
  assert.match(decodeURIComponent(p.whatsapp.decline), /Infelizmente não temos vaga/);
});

test('aceitar: passa a marcação normal e sai da lista; não se pode aceitar duas vezes', async () => {
  const { booking } = await (await book('11:00', { email: 'ana@example.com', phone: '913000111' })).json();
  let r = await admin(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' });
  assert.equal(r.status, 200);
  const accepted = (await r.json()).booking;
  assert.equal(accepted.pending, false);
  assert.equal(accepted.approval, 'accepted');
  assert.equal(accepted.status, 'confirmed');
  const list = await (await admin('/api/admin/approvals')).json();
  assert.ok(!list.pending.some((x) => x.id === booking.id));
  r = await admin(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' });
  assert.equal(r.status, 404);
  r = await admin(`/api/admin/bookings/${booking.id}/decline`, { method: 'POST' });
  assert.equal(r.status, 404, 'uma marcação já aceite não se recusa (apaga-se)');
});

test('recusar: fica cancelada, o horário volta a ficar livre e nunca recebe email de avaliação', async () => {
  const { booking } = await (await book('15:00', { email: 'rita@example.com', phone: '914000222' })).json();
  assert.ok((await slots()).includes('15:00'), 'os pedidos não ocupam a agenda');
  const r = await admin(`/api/admin/bookings/${booking.id}/decline`, { method: 'POST' });
  assert.equal(r.status, 200);
  const declined = (await r.json()).booking;
  assert.deepEqual([declined.status, declined.approval, declined.pending], ['cancelled', 'declined', false]);
  assert.ok((await slots()).includes('15:00'));
  const row = await db.get('SELECT review_email_sent, review_email_status FROM bookings WHERE id = ?', booking.id);
  assert.deepEqual([row.review_email_sent, row.review_email_status], [-1, 'declined']);
});

test('pedido que ficou por aceitar não recebe email de avaliação; desligar a opção confirma logo as novas', async () => {
  const sent = [];
  const cfg = { reviewDelayHours: 2, reviewMaxLateHours: 48, googleReviewUrl: 'https://g.page/r/x/review', baseUrl: base, shopName: 'Estúdio', ownerName: '' };
  await runReviewJob({ db, now: at(FRIDAY, '23:00'), sendEmail: async (m) => { sent.push(m.to); return { status: 'sent' }; }, cfg });
  assert.ok(!sent.includes('joao@example.com'), 'o pedido das 10:00 nunca foi aceite');
  assert.ok(sent.includes('ana@example.com'), 'a marcação aceite recebe');

  await admin('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: false } });
  const { booking, calendar } = await (await book('16:30', { email: 'sara@example.com', phone: '915000333' })).json();
  assert.equal(booking.pending, false);
  assert.ok(calendar && calendar.ics);
  assert.equal((await admin('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: 'sim' } })).status, 400);
});

test('marcações feitas pela profissional nunca ficam por aceitar', async () => {
  await admin('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: true } });
  const r = await admin('/api/admin/bookings', { method: 'POST', body: { serviceId: onlineInput(db).serviceId, date: FRIDAY, time: '17:30', name: 'Marta Lopes' } });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).booking.pending, false);
});
