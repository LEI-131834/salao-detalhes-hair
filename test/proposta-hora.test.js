'use strict';
// "Propor outra hora": o salão propõe uma hora livre num pedido e a cliente aceita ou não pelo link.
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
const { createApp } = require('../src/app');
const clock = require('../src/lib/clock');
const admin = require('../src/services/admin');
const bookings = require('../src/services/bookings');
const { buildProposalEmail } = require('../src/jobs/clientEmails');
const { testDb, at, serviceId, onlineInput, expectHttp } = require('./helpers');

const NOW = at('2026-10-12', '08:00');

async function setup() {
  const db = await testDb();
  await db.run("UPDATE settings SET value = '1' WHERE key = 'require_approval'");
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  // A cliente pede sexta às 10:00 com o Rui; o Rui já tem uma marcação às 11:00
  const req = await bookings.createBooking(db, bookings.validatePublicInput({ ...onlineInput(db, { date: '2026-10-16', time: '10:00', barberId: rui }), consent: true }), { source: 'online', now: NOW });
  const busy = await bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '11:00', name: 'Outra', phone: '913111222', barberId: rui }), { source: 'manual', now: NOW });
  return { db, rui, req, busy };
}

test('propor: só horas livres a sério; o pedido fica por aceitar, com a proposta e as mensagens prontas', async () => {
  const { db, req } = await setup();
  await expectHttp(() => bookings.proposeTime(db, req.id, { date: '2026-10-16', time: '11:00' }, { now: NOW }), 409); // ocupada
  await expectHttp(() => bookings.proposeTime(db, req.id, { date: '2026-10-11', time: '10:00' }, { now: NOW }), 400); // passado
  await expectHttp(() => bookings.proposeTime(db, req.id, { date: 'amanhã', time: '10:00' }, { now: NOW }), 400);
  const slots = await bookings.freeSlotsForProposal(db, req.id, '2026-10-16', NOW);
  assert.ok(!slots.includes('11:00') && slots.includes('15:00'), 'as horas livres não incluem a ocupada');

  const row = await bookings.proposeTime(db, req.id, { date: '2026-10-16', time: '15:00' }, { now: NOW });
  const view = bookings.present(row, { admin: true });
  assert.equal(view.pending, true);
  assert.deepEqual([view.time, view.proposal.date, view.proposal.time], ['10:00', '2026-10-16', '15:00']);
  assert.match(decodeURIComponent(view.whatsapp.proposal), /Podemos sexta-feira, 16\/10\/2026 às 15:00\?.*\/marcacao\//);
  assert.match(view.whatsapp.sms, /^sms:\+351\d{9}$/, 'o botão SMS abre só a conversa, sem texto');
  const mail = buildProposalEmail(row);
  assert.match(mail.subject, /Proposta de nova hora – 16\/10\/2026 às 15:00/);
  assert.match(mail.text, /às 15:00\?/);
  assert.match(mail.text, /\/marcacao\//);
  // Propor de novo substitui
  const again = await bookings.proposeTime(db, req.id, { date: '2026-10-16', time: '16:00' }, { now: NOW });
  assert.equal(bookings.present(again).proposal.time, '16:00');
});

test('aceitar: a marcação passa para a hora proposta e fica confirmada; recusar: o pedido continua por tratar', async () => {
  const { db, req } = await setup();
  await bookings.proposeTime(db, req.id, { date: '2026-10-16', time: '15:00' }, { now: NOW });
  const no = await bookings.respondProposal(db, req.public_token, false, NOW);
  assert.deepEqual([no.accepted, no.row.approval, no.row.proposed_start_at], [false, 'pending', null]);
  await expectHttp(() => bookings.respondProposal(db, req.public_token, true, NOW), 409); // já não há proposta

  await bookings.proposeTime(db, req.id, { date: '2026-10-16', time: '15:00' }, { now: NOW });
  const yes = await bookings.respondProposal(db, req.public_token, true, NOW);
  assert.equal(yes.accepted, true);
  const v = bookings.present(yes.row);
  assert.deepEqual([v.time, v.pending, v.proposal], ['15:00', false, null]);
  assert.equal(yes.row.approval, 'accepted');
});

test('aceitar quando a hora entretanto foi ocupada: não muda nada e avisa', async () => {
  const { db, req, rui } = await setup();
  await bookings.proposeTime(db, req.id, { date: '2026-10-16', time: '15:00' }, { now: NOW });
  await bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '15:00', name: 'Rápida', phone: '913222333', barberId: rui }), { source: 'manual', now: NOW });
  await expectHttp(() => bookings.respondProposal(db, req.public_token, true, NOW), 409);
  const row = await db.get('SELECT * FROM bookings WHERE id = ?', req.id);
  assert.deepEqual([row.approval, bookings.present(row).time], ['pending', '10:00']);
});

test('um pedido com proposta para mais tarde não é arquivado quando a hora pedida passa', async () => {
  const { db, req } = await setup();
  await bookings.proposeTime(db, req.id, { date: '2026-10-23', time: '15:00' }, { now: NOW });
  const later = at('2026-10-20', '12:00'); // a hora pedida (dia 16) passou há mais de 3 dias
  assert.ok((await bookings.listPendingApprovals(db, later)).some((b) => b.id === req.id), 'continua nos pedidos por aceitar');
  assert.equal((await db.get('SELECT approval FROM bookings WHERE id = ?', req.id)).approval, 'pending');
});

test('rotas: a dona propõe, a cliente aceita pelo link; a cabeleireira só nos pedidos dela', async () => {
  const { db, req, rui } = await setup();
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  const ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  clock.setClock(NOW);
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, cookie, csrf } = {}) => fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const login = async (body) => {
    const r = await call('/api/admin/login', { method: 'POST', body });
    const data = await r.json();
    const cookie = r.headers.get('set-cookie').split(';')[0];
    return (path, opts = {}) => call(path, { ...opts, cookie, csrf: data.csrfToken });
  };
  try {
    const owner = await login({ password: 'palavra-passe-da-dona' });
    assert.equal((await owner(`/api/admin/barbers/${ana}/password`, { method: 'PUT', body: { password: 'tesoura-da-ana-2026' } })).status, 200);
    const anaS = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });

    assert.equal((await anaS(`/api/admin/bookings/${req.id}/free-slots?date=2026-10-16`)).status, 404, 'pedido de outra cabeleireira');
    assert.equal((await anaS(`/api/admin/bookings/${req.id}/propose`, { method: 'POST', body: { date: '2026-10-16', time: '15:00' } })).status, 404);
    const slots = await (await owner(`/api/admin/bookings/${req.id}/free-slots?date=2026-10-16`)).json();
    assert.ok(slots.slots.includes('15:00'));
    assert.equal((await owner(`/api/admin/bookings/${req.id}/propose`, { method: 'POST', body: { date: '2026-10-16', time: '11:00' } })).status, 409);
    const prop = await owner(`/api/admin/bookings/${req.id}/propose`, { method: 'POST', body: { date: '2026-10-16', time: '15:00' } });
    assert.equal(prop.status, 200);
    assert.equal((await prop.json()).booking.proposal.time, '15:00');
    assert.ok(await db.get("SELECT 1 FROM notification_log WHERE kind = 'proposal' AND booking_id = ?", req.id), 'email da proposta registado');

    // A página da cliente mostra a proposta; aceitar confirma
    const page = await (await call(`/api/manage/${req.public_token}`)).json();
    assert.equal(page.booking.proposal.time, '15:00');
    const ok = await call(`/api/manage/${req.public_token}/proposal`, { method: 'POST', body: { accept: true } });
    assert.equal(ok.status, 200);
    const done = await ok.json();
    assert.deepEqual([done.booking.time, done.booking.pending, Boolean(done.calendar)], ['15:00', false, true]);
    assert.equal((await call(`/api/manage/${req.public_token}/proposal`, { method: 'POST', body: { accept: true } })).status, 409, 'só se responde uma vez');
    assert.equal((await call('/api/manage/token-que-nao-existe-1234567/proposal', { method: 'POST', body: { accept: true } })).status, 404);
  } finally {
    server.close();
    clock.resetClock();
  }
});

test('contraproposta: pede 10h, o salão propõe 15h, a cliente propõe 16h; o salão vê "antes pedia 10h" e aceita', async () => {
  const { db, req } = await setup();
  await bookings.proposeTime(db, req.id, { date: '2026-10-16', time: '15:00' }, { now: NOW });
  // "Não me dá jeito" e escolhe outra hora pelo link (no modo de pedidos qualquer hora do horário serve)
  await bookings.respondProposal(db, req.public_token, false, NOW);
  const moved = await bookings.rescheduleByClient(db, req.public_token, { date: '2026-10-16', time: '16:00' }, NOW);
  const v = bookings.present(moved, { admin: true });
  assert.deepEqual([v.time, v.pending, v.proposal], ['16:00', true, null]);
  assert.deepEqual([v.counterFrom.time, v.counterFrom.date], ['10:00', '2026-10-16'], 'o salão vê o que ela pedia ao início');
  // Muda outra vez: continua a mostrar o pedido original
  const again = await bookings.rescheduleByClient(db, req.public_token, { date: '2026-10-16', time: '17:00' }, NOW);
  assert.equal(bookings.present(again, { admin: true }).counterFrom.time, '10:00');
  // O salão aceita a hora dela: a marca desaparece e fica confirmada às 17:00
  const accepted = await bookings.acceptBooking(db, req.id, { now: NOW });
  assert.deepEqual([accepted.time, accepted.pending, accepted.counterFrom], ['17:00', false, null]);
});

test('contraproposta: o salão pode propor outra vez depois de a cliente mudar o pedido', async () => {
  const { db, req } = await setup();
  await bookings.rescheduleByClient(db, req.public_token, { date: '2026-10-16', time: '16:00' }, NOW);
  const again = await bookings.proposeTime(db, req.id, { date: '2026-10-16', time: '16:30' }, { now: NOW });
  const v = bookings.present(again, { admin: true });
  assert.deepEqual([v.proposal.time, v.counterFrom.time], ['16:30', '10:00']);
  // A cliente aceita a nova proposta: confirmada às 16:30, sem marcas
  const yes = await bookings.respondProposal(db, req.public_token, true, NOW);
  assert.deepEqual([bookings.present(yes.row).time, bookings.present(yes.row, { admin: true }).counterFrom, yes.row.approval], ['16:30', null, 'accepted']);
});

test('SMS manual: um só botão que abre a conversa com o número da cliente, sem texto escrito', async () => {
  const { db, req } = await setup();
  const view = bookings.present(await db.get('SELECT * FROM bookings WHERE id = ?', req.id), { admin: true });
  assert.equal(view.whatsapp.sms, 'sms:+351912345678');
  assert.ok(!/body=/.test(view.whatsapp.sms));
});
