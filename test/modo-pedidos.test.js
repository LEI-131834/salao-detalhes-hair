'use strict';
// Modo de pedidos (ligado por defeito): a cliente vê as horas do salão, sem as marcações feitas;
// escolhe o dia e a hora e fica um pedido por aceitar. Só o salão confirma (aceitar) ou recusa.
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
const { testDb, at, onlineInput, serviceId } = require('./helpers');

const FRIDAY = '2026-10-16';
let server, base, H, db;

test.before(async () => {
  db = await testDb();
  await db.run("UPDATE settings SET value = '1' WHERE key = 'require_approval'");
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
const accept = (id) => admin(`/api/admin/bookings/${id}/accept`, { method: 'POST' });
const slots = async (barberId = 'any') => (await (await req(`/api/availability/slots?serviceId=${onlineInput(db).serviceId}&barberId=${barberId}&date=${FRIDAY}`)).json()).slots;

test('com o modo ligado, as horas continuam visíveis e um pedido não ocupa a agenda', async () => {
  assert.equal((await (await req('/api/config')).json()).requireApproval, true);
  const before = await slots();
  const r = await book('10:00', { email: 'joao@example.com', phone: '912000001' });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).booking.pending, true);
  assert.deepEqual(await slots(), before, 'o pedido não tira a hora da lista');
});

test('dois pedidos para a mesma hora são aceitos; o segundo avisa do conflito e só entra com "forçar"', async () => {
  const a = (await (await book('11:00', { email: 'a1@example.com', phone: '912000002' })).json()).booking;
  const b = (await (await book('11:00', { email: 'a2@example.com', phone: '912000003' })).json()).booking;
  assert.equal((await admin(`/api/admin/bookings/${a.id}/accept`, { method: 'POST' })).status, 200);
  const blocked = await admin(`/api/admin/bookings/${b.id}/accept`, { method: 'POST' });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'CONFLICT');
  const forced = await admin(`/api/admin/bookings/${b.id}/accept`, { method: 'POST', body: { force: true } });
  assert.equal(forced.status, 200);
  assert.equal((await forced.json()).booking.approval, 'accepted');
});

test('a cliente sem preferência fica com uma cabeleireira; a lista de pedidos mostra essa informação', async () => {
  const { booking } = await (await book('15:00', { email: 'np@example.com', phone: '912000004' })).json();
  assert.equal(booking.barberName, null, 'a cliente sem preferência não vê o nome');
  assert.equal(booking.noPreference, true);
  const list = await (await admin('/api/admin/approvals')).json();
  const p = list.pending.find((x) => x.id === booking.id);
  assert.ok(p, 'o pedido aparece na lista');
  assert.equal(p.noPreference, true);
  assert.ok(p.barberName, 'a gestão vê a cabeleireira atribuída');
  assert.ok(Array.isArray(p.warnings));
});

test('desligar o modo: as horas ocupadas deixam de aparecer e as novas marcações ficam logo confirmadas', async () => {
  await admin('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: false } });
  const { booking } = await (await book('16:30', { email: 'sara@example.com', phone: '915000333' })).json();
  assert.equal(booking.pending, false);
  assert.ok(!(await slots()).includes('16:30'), 'a marcação confirmada ocupa a hora');
  await admin('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: true } });
});

test('aceite sem preferência passa para a outra cabeleireira quando a dona aceita outra com a mesma; a cliente não vê o nome', async () => {
  const other = (await db.run("INSERT INTO barbers (name, specialty, days_off, sort_order) VALUES ('Sofia', 'Cor', '', 1)")).lastInsertRowid;
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  const free = (await (await book('12:00', { email: 'livre@example.com', phone: '916000001' })).json()).booking;
  assert.equal((await accept(free.id)).status, 200);
  const first = await db.get('SELECT barber_id, public_token FROM bookings WHERE id = ?', free.id);

  // Outra cliente pede a mesma cabeleireira à mesma hora: aceita sem conflito e a sem preferência muda
  const chosen = (await (await book('12:00', { email: 'escolhe@example.com', phone: '916000002', barberId: first.barber_id })).json()).booking;
  const list = await (await admin('/api/admin/approvals')).json();
  assert.deepEqual(list.pending.find((x) => x.id === chosen.id).warnings, [], 'a lista já não mostra conflito');
  assert.equal((await accept(chosen.id)).status, 200);
  const moved = await db.get('SELECT barber_id FROM bookings WHERE id = ?', free.id);
  assert.notEqual(moved.barber_id, first.barber_id);
  assert.ok([rui, Number(other)].includes(moved.barber_id));

  // A página da cliente continua sem nome
  const manage = await (await req(`/api/manage/${first.public_token}`)).json();
  assert.equal(manage.booking.barberName, null);
  assert.equal(manage.booking.noPreference, true);

  // As duas ocupadas: um terceiro pedido com a cabeleireira da sem preferência já dá conflito
  const third = (await (await book('12:00', { email: 'terceira@example.com', phone: '916000003', barberId: moved.barber_id })).json()).booking;
  const r = await accept(third.id);
  assert.equal(r.status, 409);
  assert.equal((await db.get('SELECT barber_id FROM bookings WHERE id = ?', free.id)).barber_id, moved.barber_id, 'sem para onde ir, não mexe');
});

test('quem escolheu uma cabeleireira nunca é trocada', async () => {
  const sofia = (await db.get("SELECT id FROM barbers WHERE name = 'Sofia'")).id;
  const a = (await (await book('17:00', { email: 'fixa@example.com', phone: '917000001', barberId: sofia })).json()).booking;
  await accept(a.id);
  const b = (await (await book('17:00', { email: 'outra@example.com', phone: '917000002', barberId: sofia })).json()).booking;
  assert.equal((await accept(b.id)).status, 409);
  assert.equal((await db.get('SELECT barber_id FROM bookings WHERE id = ?', a.id)).barber_id, sofia);
});

test('email de confirmação: simples, com um link para gerir e um link .ics do calendário; o pedido não leva calendário', async () => {
  const { buildConfirmationEmail } = require('../src/jobs/clientEmails');
  const row = await db.get("SELECT * FROM bookings WHERE status = 'confirmed' AND approval = 'accepted' LIMIT 1");
  const confirmed = buildConfirmationEmail(row);
  assert.match(confirmed.text, /Adicionar ao calendário \(Apple, Google e Outlook\):\nhttp\S+\/api\/calendar\/\S+\.ics/);
  assert.equal((confirmed.html.match(/<a /g) || []).length, 2, 'só dois links');
  assert.doesNotMatch(confirmed.html, /<table|<img|<button|display:inline-block/, 'sem tabelas, imagens nem botões');
  assert.doesNotMatch(confirmed.html + confirmed.text, /outlook\.live\.com|calendar\.google\.com/, 'sem links longos de outros sites');
  const request = buildConfirmationEmail({ ...row, approval: 'pending' });
  assert.doesNotMatch(request.text, /calendário/);
  assert.equal((request.html.match(/<a /g) || []).length, 1);
  assert.equal((await req(`/api/calendar/${row.public_token}.ics`)).status, 200, 'depois de aceite, o .ics existe');
});

/** Um pedido por aceitar já passado (o relógio dos testes está a 12/10 às 10:00). */
async function pendingAt(name, phone, token, startIso, endIso) {
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  const r = await db.run(
    `INSERT INTO bookings (barber_id, barber_name, service_id, service_name, duration_min, price_cents, customer_name, customer_phone,
      start_at, end_at, status, source, created_at, public_token, approval, no_preference)
     VALUES (?, 'Rui', ?, 'Corte', 30, 1200, ?, ?, ?, ?, 'confirmed', 'online', '2026-09-20T09:00:00.000Z', ?, 'pending', 0)`,
    rui, serviceId(db, 'Corte'), name, phone, startIso, endIso, token);
  return r.lastInsertRowid;
}

test('pedido que já passou há pouco: sai da lista de pedidos por aceitar, não se aceita, mas pode recusar-se', async () => {
  const id = await pendingAt('Pedido Antigo', '918333444', 'antigo-token-0123456789', '2026-10-10T09:00:00.000Z', '2026-10-10T09:30:00.000Z');
  const list = await (await admin('/api/admin/approvals')).json();
  assert.equal(list.pending.some((p) => p.id === id), false, 'não aparece na lista de pedidos por aceitar');
  assert.equal(list.stale.some((p) => p.id === id), true, 'mas aparece em "já passaram, por tratar"');
  assert.equal((await admin(`/api/admin/bookings/${id}/accept`, { method: 'POST' })).status, 400, 'não se aceita um pedido que já passou');
  assert.equal((await admin(`/api/admin/bookings/${id}/decline`, { method: 'POST' })).status, 200, 'mas pode recusar-se para o arquivar');
  const depois = await (await admin('/api/admin/approvals')).json();
  assert.equal(depois.stale.some((p) => p.id === id), false, 'recusado, deixa de estar por tratar');
});

test('pedido por tratar há mais de 3 dias: arquiva-se sozinho como "não tratado", sem email nem avaliação', async () => {
  const clients = require('../src/services/clients');
  const bookingsSvc = require('../src/services/bookings');
  const old = await pendingAt('Pedido Esquecido', '918555666', 'esquecido-token-012345678', '2026-10-01T09:00:00.000Z', '2026-10-01T09:30:00.000Z');
  const recent = await pendingAt('Pedido Recente', '918777888', 'recente-token-0123456789', '2026-10-10T09:00:00.000Z', '2026-10-10T09:30:00.000Z');

  const list = await (await admin('/api/admin/approvals')).json();
  assert.equal(list.stale.some((p) => p.id === old), false, 'o de há mais de 3 dias já não está por tratar');
  assert.equal(list.stale.some((p) => p.id === recent), true, 'o de há 2 dias continua por tratar');

  const row = await db.get('SELECT status, approval, cancelled_by, review_email_sent, review_email_status FROM bookings WHERE id = ?', old);
  assert.deepEqual([row.status, row.approval, row.cancelled_by, row.review_email_sent, row.review_email_status], ['cancelled', 'expired', 'system', -1, 'expired']);
  assert.equal((await db.get('SELECT approval FROM bookings WHERE id = ?', recent)).approval, 'pending', 'o recente fica como estava');

  // Fica no histórico da cliente, como "expired"
  const card = await clients.getClient(db, clients.clientKey({ customer_phone: '918555666' }), { now: at('2026-10-12', '10:00') });
  assert.equal(card.history[0].state, 'expired');

  // Correr outra vez não faz nada de novo
  assert.equal(await bookingsSvc.expireStaleApprovals(db, at('2026-10-12', '10:00')), 0);
});

test('recusar: um pedido futuro avisa a cliente por email; um que já passou só se arquiva, sem avisar', async () => {
  const future = { id: await pendingAt('Pedido Futuro Email', '919000111', 'futuro-email-0123456789', '2026-10-16T17:00:00.000Z', '2026-10-16T17:30:00.000Z') };
  await db.run("UPDATE bookings SET customer_email = 'futura@example.com' WHERE id = ?", future.id);
  const past = await pendingAt('Pedido Passado Email', '919000222', 'passado-email-0123456789', '2026-10-11T09:00:00.000Z', '2026-10-11T09:30:00.000Z');
  await db.run("UPDATE bookings SET customer_email = 'passada@example.com' WHERE id = ?", past);

  assert.equal((await admin(`/api/admin/bookings/${future.id}/decline`, { method: 'POST' })).status, 200);
  assert.equal((await admin(`/api/admin/bookings/${past}/decline`, { method: 'POST' })).status, 200);
  await new Promise((r) => setTimeout(r, 200)); // os emails saem em segundo plano

  const emails = async (id) => (await db.all("SELECT kind FROM notification_log WHERE channel = 'email' AND booking_id = ?", id)).map((r) => r.kind);
  assert.ok((await emails(future.id)).length > 0, 'o pedido futuro recusado manda email');
  assert.deepEqual(await emails(past), [], 'o pedido que já passou não manda nada');
});
