'use strict';
// Serviços e horário por cabeleireira, confirmação/lembrete por email, a cliente cancelar/remarcar e faltas.
const test = require('node:test');
const assert = require('node:assert/strict');
const { testDb, at, serviceId, onlineInput, expectHttp } = require('./helpers');
const availability = require('../src/services/availability');
const bookings = require('../src/services/bookings');
const admin = require('../src/services/admin');
const clientEmails = require('../src/jobs/clientEmails');

const NOW = at('2026-10-12', '08:00'); // segunda
const FRIDAY = '2026-10-16';

async function team() {
  const db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  const ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  return { db, rui, ana };
}
const online = (db, input, now = NOW) => bookings.createBooking(db, bookings.validatePublicInput({ ...input, consent: true }), { source: 'online', now });
const client = (i) => ({ name: `Cliente ${i}`, email: `c${i}@example.com`, phone: `91234567${i}` });
const fakeMail = () => { const sent = []; const fn = async (m) => { sent.push(m); return { status: 'sent' }; }; fn.sent = sent; return fn; };

/* ---------- Serviços por cabeleireira ---------- */

test('serviços por cabeleireira: quem não faz não aparece; preço e duração próprios contam na marcação', async () => {
  const { db, rui, ana } = await team();
  const corte = serviceId(db, 'Corte'); // 30 min, 12 €
  const barba = serviceId(db, 'Barba');
  await admin.updateBarberServices(db, ana, [{ serviceId: corte, enabled: true, price: '15', durationMin: 45 }, { serviceId: barba, enabled: false }]);

  const forBarba = await admin.barbersForService(db, barba);
  assert.deepEqual(forBarba.map((b) => b.id), [rui]);
  const forCorte = await admin.barbersForService(db, corte);
  assert.deepEqual(forCorte.map((b) => [b.name, b.durationMin, b.priceCents]), [['Rui', 30, 1200], ['Ana', 45, 1500]]);

  await expectHttp(() => online(db, onlineInput(db, { serviceId: barba, barberId: ana })), 400);
  const r = await online(db, onlineInput(db, { serviceId: corte, barberId: ana }));
  assert.equal(r.duration_min, 45);
  assert.equal(r.price_cents, 1500);
  assert.equal(r.end_at, at(FRIDAY, '10:45').toISOString());

  // Sem preferência para a barba: só o Rui pode ficar com ela
  const any = await online(db, onlineInput(db, { serviceId: barba, time: '11:00', ...client(2) }));
  assert.equal(any.barber_id, rui);
  // Gestão: marcar a Ana para a barba pede confirmação
  const e = await expectHttp(() => bookings.createBooking(db, bookings.validateManualInput({ serviceId: barba, barberId: ana, date: FRIDAY, time: '15:00', name: 'Balcão' }), { source: 'manual', now: NOW }), 409);
  assert.match(e.message, /não faz este serviço/);
});

test('horário próprio: a cabeleireira só tem horas dentro do seu horário nesse dia', async () => {
  const { db, ana } = await team();
  await admin.updateBarberHours(db, ana, [{ weekday: 5, open: '09:30', close: '12:00' }]); // sexta só de manhã
  const slots = await availability.getSlotsForDay(db, { date: FRIDAY, durationMin: 30, now: NOW, barberId: ana });
  assert.equal(slots[0].time, '09:30');
  assert.equal(slots.at(-1).time, '11:30');
  // Os outros dias continuam com o horário do salão
  const thu = await availability.getSlotsForDay(db, { date: '2026-10-15', durationMin: 30, now: NOW, barberId: ana });
  assert.equal(thu.at(-1).time, '18:30');
  await expectHttp(() => admin.updateBarberHours(db, ana, [{ weekday: 5, open: '12:00', close: '09:00' }]), 400);
  // Na gestão, marcar fora do horário dela pede confirmação
  await expectHttp(() => bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), barberId: ana, date: FRIDAY, time: '15:00', name: 'Balcão' }), { source: 'manual', now: NOW }), 409);
});

/* ---------- A cliente cancela ou remarca ---------- */

test('cliente: vê, remarca (a própria hora não conta como ocupada) e cancela pelo link', async () => {
  const { db, rui } = await team();
  const row = await online(db, onlineInput(db, { barberId: rui }));
  const view = await bookings.presentForClient(db, row, NOW);
  assert.equal(view.status, 'active');
  assert.equal(view.canChange, true);

  // Passar das 10:00 para as 10:15 (sobrepõe-se a si própria: tem de ser permitido)
  const moved = await bookings.rescheduleByClient(db, row.public_token, { date: FRIDAY, time: '10:15' }, NOW);
  assert.equal(moved.start_at, at(FRIDAY, '10:15').toISOString());
  // Hora ocupada por outra cliente
  await online(db, onlineInput(db, { barberId: rui, time: '14:30', ...client(2) }));
  await expectHttp(() => bookings.rescheduleByClient(db, row.public_token, { date: FRIDAY, time: '14:30' }, NOW), 409);

  const cancelled = await bookings.cancelByClient(db, row.public_token, NOW);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelled_by, 'client');
  await expectHttp(() => bookings.cancelByClient(db, row.public_token, NOW), 409);
  await expectHttp(() => bookings.cancelByClient(db, 'x'.repeat(24), NOW), 404);
});

test('cliente: depois do prazo (2 h antes) já não altera online', async () => {
  const { db } = await team();
  const row = await online(db, onlineInput(db));
  const late = at(FRIDAY, '08:30'); // 1 h 30 antes das 10:00
  const view = await bookings.presentForClient(db, row, late);
  assert.equal(view.canChange, false);
  await expectHttp(() => bookings.cancelByClient(db, row.public_token, late), 409);
  await clientEmails.updateMessageSettings(db, { clientChangeHours: 1 });
  assert.equal((await bookings.presentForClient(db, row, late)).canChange, true);
});

/* ---------- Emails ---------- */

test('confirmação por email com o link para gerir a marcação', async () => {
  const { db } = await team();
  const row = await online(db, onlineInput(db));
  const mail = fakeMail();
  assert.equal(await clientEmails.sendConfirmation(db, row, { sendEmail: mail }), true);
  assert.match(mail.sent[0].subject, /Marcação confirmada/);
  assert.ok(mail.sent[0].text.includes(`/marcacao/${row.public_token}`));
  await clientEmails.updateMessageSettings(db, { confirmationEnabled: false });
  assert.equal(await clientEmails.sendConfirmation(db, row, { sendEmail: mail }), false);
  assert.equal(mail.sent.length, 1);
});

test('lembrete: sai uma vez, X horas antes; quem marcou em cima da hora não recebe', async () => {
  const { db } = await team();
  const early = await online(db, onlineInput(db)); // marcada segunda para sexta 10:00
  const mail = fakeMail();
  // 30 h antes: ainda não
  assert.equal((await clientEmails.runReminderJob({ db, now: at('2026-10-15', '04:00'), sendEmail: mail })).sent, 0);
  // 23 h antes: sai
  assert.equal((await clientEmails.runReminderJob({ db, now: at('2026-10-15', '11:00'), sendEmail: mail })).sent, 1);
  assert.match(mail.sent[0].subject, /^Lembrete:/);
  assert.equal((await clientEmails.runReminderJob({ db, now: at('2026-10-15', '12:00'), sendEmail: mail })).sent, 0, 'só uma vez');
  // Marcada na véspera à noite para as 15:00 do dia seguinte (menos de 24 h): não recebe lembrete
  const lastMinute = await online(db, onlineInput(db, { time: '15:00', ...client(3) }), at('2026-10-15', '20:00'));
  const r = await clientEmails.runReminderJob({ db, now: at('2026-10-15', '21:00'), sendEmail: mail });
  assert.equal(r.skipped, 1);
  assert.equal((await db.get('SELECT reminder_sent FROM bookings WHERE id = ?', lastMinute.id)).reminder_sent, -1);
  assert.equal((await db.get('SELECT reminder_sent FROM bookings WHERE id = ?', early.id)).reminder_sent, 1);
});

/* ---------- Faltas ---------- */

test('faltas: só depois da hora; contam no histórico e bloqueiam a marcação online a partir do limite', async () => {
  const { db } = await team();
  const row = await online(db, onlineInput(db));
  await expectHttp(() => bookings.setNoShow(db, row.id, true, NOW), 400);
  const after = at(FRIDAY, '11:00');
  const marked = await bookings.setNoShow(db, row.id, true, after);
  assert.equal(marked.noShow, true);
  // Quem faltou não recebe pedido de avaliação
  assert.equal((await db.get('SELECT review_email_sent FROM bookings WHERE id = ?', row.id)).review_email_sent, -1);
  const [withCount] = await bookings.withNoShowCounts(db, [marked], after);
  assert.equal(withCount.noShowCount, 1);

  // Sem limite: marca na mesma
  await online(db, onlineInput(db, { date: '2026-10-21' }), after);
  // Limite 1: o mesmo telemóvel (ou email) já não marca online
  await clientEmails.updateMessageSettings(db, { noShowLimit: 1 });
  const e = await expectHttp(() => online(db, onlineInput(db, { date: '2026-10-22', email: 'outro@example.com' }), after), 403);
  assert.match(e.message, /contacte o salão/);
  // Desfazer a falta: volta a poder
  await bookings.setNoShow(db, row.id, false, after);
  await online(db, onlineInput(db, { date: '2026-10-22', email: 'outro@example.com' }), after);
});
