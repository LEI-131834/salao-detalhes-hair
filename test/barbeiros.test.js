'use strict';
// Várias cabeleireiras: agendas separadas, folgas, "sem preferência", bloqueios e gestão da equipa.
const test = require('node:test');
const assert = require('node:assert/strict');
const { testDb, at, serviceId, onlineInput, expectHttp } = require('./helpers');
const availability = require('../src/services/availability');
const bookings = require('../src/services/bookings');
const admin = require('../src/services/admin');

const NOW = at('2026-10-12', '08:00'); // segunda-feira
const FRIDAY = '2026-10-16';
const WEDNESDAY = '2026-10-14';

/** BD de teste com três cabeleireiras: Rui (já existe), Ana (folga à quarta) e Zé. */
async function teamDb() {
  const db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  const ana = (await admin.createBarber(db, { name: 'Ana', specialty: 'Fades', daysOff: [3] })).id;
  const ze = (await admin.createBarber(db, { name: 'Zé' })).id;
  return { db, rui, ana, ze };
}

const online = (db, input) => bookings.createBooking(db, bookings.validatePublicInput({ ...input, consent: true }), { source: 'online', now: NOW });
const client = (i) => ({ name: `Cliente ${i}`, email: `c${i}@example.com`, phone: `91234567${i}` });

test('cada cabeleireira tem a sua agenda: a mesma hora pode ser marcada com cabeleireiras diferentes', async () => {
  const { db, rui, ana } = await teamDb();
  const a = await online(db, onlineInput(db, { barberId: rui, ...client(1) }));
  const b = await online(db, onlineInput(db, { barberId: ana, ...client(2) }));
  assert.equal(a.barber_name, 'Rui');
  assert.equal(b.barber_name, 'Ana');
  // Com o Rui, as 10:00 já não existem; sem preferência ainda há o Zé
  const ruiSlots = await availability.getSlotsForDay(db, { date: FRIDAY, durationMin: 30, now: NOW, barberId: rui });
  assert.ok(!ruiSlots.some((s) => s.time === '10:00'));
  const any = await availability.getSlotsForDay(db, { date: FRIDAY, durationMin: 30, now: NOW });
  assert.deepEqual(any.find((s) => s.time === '10:00').barberIds.length, 1);
  await expectHttp(() => online(db, onlineInput(db, { barberId: rui, ...client(3) })), 409);
});

test('folga semanal: a cabeleireira não aparece nesse dia, mas os outros sim', async () => {
  const { db, ana } = await teamDb();
  assert.equal((await availability.getSlotsForDay(db, { date: WEDNESDAY, durationMin: 30, now: NOW, barberId: ana })).length, 0);
  const days = await availability.getDaysAvailability(db, { from: '2026-10-13', to: '2026-10-17', durationMin: 30, now: NOW, barberId: ana });
  assert.deepEqual(days.map((d) => d.available), [true, false, true, true, true]);
  assert.ok((await availability.getSlotsForDay(db, { date: WEDNESDAY, durationMin: 30, now: NOW })).length > 0);
  await expectHttp(() => online(db, onlineInput(db, { date: WEDNESDAY, barberId: ana })), 409);
});

test('sem preferência: fica com a cabeleireira livre com menos marcações nesse dia', async () => {
  const { db, rui, ana, ze } = await teamDb();
  await online(db, onlineInput(db, { barberId: rui, time: '11:00', ...client(1) }));
  await online(db, onlineInput(db, { barberId: ana, time: '11:00', ...client(2) }));
  const r = await online(db, onlineInput(db, { barberId: 'any', time: '15:00', ...client(3) }));
  assert.equal(r.barber_id, ze); // o Zé ainda não tinha nada
  const r2 = await online(db, onlineInput(db, { barberId: null, time: '15:00', ...client(4) }));
  assert.equal(r2.barber_id, rui); // empate Rui/Ana: o primeiro pela ordem
  const r3 = await online(db, onlineInput(db, { time: '15:00', ...client(5) }));
  assert.equal(r3.barber_id, ana);
  await expectHttp(() => online(db, onlineInput(db, { time: '15:00', ...client(6) })), 409); // todos ocupados
});

test('cabeleireira inativa ou inexistente não pode ser escolhido online', async () => {
  const { db, ze } = await teamDb();
  await admin.updateBarber(db, ze, { name: 'Zé', active: false });
  await expectHttp(() => online(db, onlineInput(db, { barberId: ze })), 400);
  await expectHttp(() => online(db, onlineInput(db, { barberId: 9999 })), 400);
  assert.ok(!(await admin.listBarbers(db)).some((b) => b.id === ze));
  assert.ok((await admin.listBarbers(db, { includeInactive: true })).some((b) => b.id === ze));
});

test('bloqueios: de uma cabeleireira só tiram as horas dele; do salão tiram as de todos', async () => {
  const { db, rui, ana } = await teamDb();
  await admin.createBlock(db, { kind: 'days', startDate: FRIDAY, barberId: rui, reason: 'Férias' });
  assert.equal((await availability.getSlotsForDay(db, { date: FRIDAY, durationMin: 30, now: NOW, barberId: rui })).length, 0);
  assert.ok((await availability.getSlotsForDay(db, { date: FRIDAY, durationMin: 30, now: NOW, barberId: ana })).length > 0);
  const { block } = await admin.createBlock(db, { kind: 'hours', date: FRIDAY, from: '09:30', to: '12:00' });
  assert.equal(block.barberId, null);
  const anaSlots = await availability.getSlotsForDay(db, { date: FRIDAY, durationMin: 30, now: NOW, barberId: ana });
  assert.ok(!anaSlots.some((s) => s.time < '12:00'));
  const listed = await admin.listBlocks(db, { fromIso: NOW.toISOString() });
  assert.deepEqual(listed.map((b) => b.barberName), ['Rui', null]);
});

test('marcação manual: com várias cabeleireiras é preciso escolher; avisa só de conflitos do mesma cabeleireira', async () => {
  const { db, rui, ana } = await teamDb();
  const base = { serviceId: serviceId(db, 'Corte'), date: FRIDAY, time: '10:00', name: 'Balcão' };
  await expectHttp(() => bookings.createBooking(db, bookings.validateManualInput(base), { source: 'manual', now: NOW }), 400);
  await bookings.createBooking(db, bookings.validateManualInput({ ...base, barberId: rui }), { source: 'manual', now: NOW });
  // Outra cabeleireira à mesma hora: sem conflito
  const b = await bookings.createBooking(db, bookings.validateManualInput({ ...base, barberId: ana }), { source: 'manual', now: NOW });
  assert.equal(b.forced_overlap, 0);
  // Mesma cabeleireira: pede confirmação
  const e = await expectHttp(() => bookings.createBooking(db, bookings.validateManualInput({ ...base, barberId: rui }), { source: 'manual', now: NOW }), 409);
  assert.match(e.message, /Rui/);
  // Folga da Ana à quarta: aviso de fora de horas
  const off = await expectHttp(() => bookings.createBooking(db, bookings.validateManualInput({ ...base, date: WEDNESDAY, barberId: ana }), { source: 'manual', now: NOW }), 409);
  assert.match(off.message, /fora do horário de Ana/);
});

test('editar: passar a marcação para outra cabeleireira', async () => {
  const { db, rui, ana } = await teamDb();
  const row = await online(db, onlineInput(db, { barberId: rui }));
  const input = bookings.validateManualInput({ serviceId: row.service_id, date: FRIDAY, time: '10:00', name: row.customer_name, barberId: ana });
  const up = await bookings.updateBooking(db, row.id, input, { now: NOW });
  assert.equal(up.barber_id, ana);
  assert.equal(up.barber_name, 'Ana');
  // Sem cabeleireira no pedido: mantém o atual
  const same = await bookings.updateBooking(db, row.id, bookings.validateManualInput({ ...input, barberId: undefined }), { now: NOW });
  assert.equal(same.barber_id, ana);
});

test('gestão da equipa: validação, ordem, último ativo e remoção com marcações futuras', async () => {
  const { db, rui, ana, ze } = await teamDb();
  await expectHttp(() => admin.createBarber(db, { name: 'X' }), 400);
  await expectHttp(() => admin.createBarber(db, { name: 'Todos os dias', daysOff: [0, 1, 2, 3, 4, 5, 6] }), 400);
  const order = await admin.reorderBarbers(db, [ze, ana, rui]);
  assert.deepEqual(order.map((b) => b.name), ['Zé', 'Ana', 'Rui']);
  assert.equal(order[0].initials, 'Z');
  await online(db, onlineInput(db, { barberId: ana }));
  await expectHttp(() => admin.deleteBarber(db, ana, NOW), 409);
  assert.deepEqual(await admin.deleteBarber(db, ze, NOW), { ok: true });
  await admin.updateBarber(db, ana, { name: 'Ana', active: false });
  await expectHttp(() => admin.updateBarber(db, rui, { name: 'Rui', active: false }), 400); // ficaria sem ninguém
});

test('donas: pode haver várias (sócias); marcar uma não tira a marca à outra', async () => {
  const { db, rui, ana } = await teamDb();
  assert.equal((await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true })).isOwner, true);
  await admin.updateBarber(db, ana, { name: 'Ana', daysOff: [3], isOwner: true });
  const team = await admin.listBarbers(db);
  assert.deepEqual(team.filter((b) => b.isOwner).map((b) => b.name).sort(), ['Ana', 'Rui']);
  // Tirar o acesso total a uma não mexe na outra
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: false });
  assert.deepEqual((await admin.listBarbers(db)).filter((b) => b.isOwner).map((b) => b.name), ['Ana']);
  // Sem isOwner no pedido, não mexe
  await admin.updateBarber(db, ana, { name: 'Ana', daysOff: [3] });
  assert.equal((await admin.listBarbers(db)).find((b) => b.id === ana).isOwner, true);
});

test('a marcação guarda o nome da cabeleireira e as mensagens dizem com quem é', async () => {
  const { db, ana } = await teamDb();
  const row = await online(db, onlineInput(db, { barberId: ana }));
  const p = bookings.present(row, { admin: true });
  assert.equal(p.barberName, 'Ana');
  assert.match(decodeURIComponent(p.whatsapp.confirm), /Corte com Ana/);
  await admin.updateBarber(db, ana, { name: 'Ana Sofia' });
  assert.equal((await db.get('SELECT barber_name FROM bookings WHERE id = ?', row.id)).barber_name, 'Ana');
});

test('conta única: marcação manual sem cabeleireira fica no lugar livre; com os dois ocupados pede para forçar', async () => {
  const { db, rui, ana, ze } = await teamDb();
  await db.run('UPDATE barbers SET active = 0 WHERE id = ?', ze); // duas a trabalhar, como no salão
  await db.run("INSERT INTO settings (key, value) VALUES ('shared_team', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const mk = (name) => bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: FRIDAY, time: '10:00', name }), { source: 'manual', now: NOW });
  const a = await mk('Ana Um');
  const b = await mk('Bia Dois');
  assert.deepEqual([a.barber_id, b.barber_id].sort(), [rui, ana].sort(), 'duas clientes à mesma hora, uma em cada lugar');
  await expectHttp(() => mk('Cris Tres'), 409);
});
