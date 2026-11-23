'use strict';
// Ficha de cliente, caixa, relatórios e marcações repetidas.
const test = require('node:test');
const assert = require('node:assert/strict');
const { testDb, at, serviceId, onlineInput, expectHttp } = require('./helpers');
const bookings = require('../src/services/bookings');
const admin = require('../src/services/admin');
const clients = require('../src/services/clients');
const reports = require('../src/services/reports');

const NOW = at('2026-10-12', '08:00');
const FRIDAY = '2026-10-16';
const AFTER = at('2026-10-20', '12:00');
const online = (db, input, now = NOW) => bookings.createBooking(db, bookings.validatePublicInput({ ...input, consent: true }), { source: 'online', now });
const manual = (db, body, now = NOW) => bookings.createBooking(db, bookings.validateManualInput(body), { source: 'manual', now });

test('ficha de cliente: visitas, faltas, total gasto, notas e histórico', async () => {
  const db = await testDb();
  const a = await online(db, onlineInput(db));
  await online(db, onlineInput(db, { time: '15:00' }));
  await bookings.setNoShow(db, a.id, true, AFTER);
  await online(db, onlineInput(db, { time: '16:30', name: 'Outro Cliente', email: 'o@example.com', phone: '913000000' }));
  const list = await clients.listClients(db, { now: AFTER });
  const joao = list.find((c) => c.phone === '912345678');
  assert.deepEqual([joao.visits, joao.noShows, joao.spentCents], [1, 1, 1200]);
  assert.equal((await clients.listClients(db, { q: '912 345', now: AFTER })).length, 1);
  assert.equal((await clients.listClients(db, { q: 'outro', now: AFTER }))[0].name, 'Outro Cliente');

  await clients.setClientNotes(db, joao.key, 'Máquina 2 dos lados, tesoura em cima', AFTER);
  const card = await clients.getClient(db, joao.key, { now: AFTER });
  assert.equal(card.notes, 'Máquina 2 dos lados, tesoura em cima');
  assert.deepEqual(card.history.map((h) => h.state).sort(), ['done', 'no_show']);
  assert.equal(card.favouriteService, 'Corte');
  await expectHttp(() => clients.getClient(db, 'x:nada', { now: AFTER }), 400);
});

test('caixa: cobrar com método, valor e gorjeta; anular', async () => {
  const db = await testDb();
  const row = await online(db, onlineInput(db));
  await expectHttp(() => bookings.setPayment(db, row.id, { method: 'cheque' }, AFTER), 400);
  const p = await bookings.setPayment(db, row.id, { method: 'mbway', amount: '10,50', tip: '2' }, AFTER);
  assert.deepEqual([p.paid.method, p.paid.amountCents, p.paid.tipCents], ['mbway', 1050, 200]);
  const d = await bookings.setPayment(db, row.id, { method: 'dinheiro' }, AFTER);
  assert.equal(d.paid.amountCents, 1200, 'sem valor = o preço');
  assert.equal((await bookings.clearPayment(db, row.id)).paid, null);
});

test('relatórios: faturação, caixa por método, faltas, comissões e CSV', async () => {
  const db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  await admin.updateBarber(db, rui, { name: 'Rui', commissionPct: 40 });
  const a = await online(db, onlineInput(db));
  const b = await online(db, onlineInput(db, { time: '15:00', name: 'Ana Costa', email: 'a@example.com', phone: '913111222' }));
  const c = await online(db, onlineInput(db, { time: '17:00', name: 'Rita Sá', email: 'r@example.com', phone: '913111333' }));
  await bookings.setPayment(db, a.id, { method: 'mbway', tip: '1' }, AFTER);
  await bookings.setPayment(db, b.id, { method: 'dinheiro', amount: '10' }, AFTER);
  await bookings.setNoShow(db, c.id, true, AFTER);

  const r = await reports.report(db, { from: '2026-10-01', to: '2026-10-31', now: AFTER });
  assert.deepEqual([r.total.done, r.total.noShows, r.total.revenueCents, r.total.receivedCents, r.total.tipsCents], [2, 1, 2200, 2200, 100]);
  assert.equal(r.total.noShowRate, 33.3);
  assert.deepEqual(r.byMethod.map((m) => [m.method, m.cents]), [['mbway', 1300], ['dinheiro', 1000]]);
  assert.deepEqual([r.byBarber[0].name, r.byBarber[0].commissionCents], ['Rui', 880]);
  assert.deepEqual(r.topServices.map((s) => [s.name, s.count]), [['Corte', 2]]);

  const csv = await reports.exportCsv(db, { from: '2026-10-01', to: '2026-10-31', now: AFTER });
  assert.ok(csv.startsWith('﻿Data;Hora;Cabeleireira'));
  assert.match(csv, /16\/10\/2026;10:00;Rui;João Silva;912 345 678;.*;Concluída;Sim;MB Way;12,00;1,00;Online/);
  assert.match(csv, /Faltou/);
  await expectHttp(() => reports.report(db, { from: '2026-10-31', to: '2026-10-01', now: AFTER }), 400);
});

test('marcações repetidas: de X em X semanas; as ocupadas são saltadas; apagar esta e as seguintes', async () => {
  const db = await testDb();
  // A terceira sexta já está ocupada às 10:00
  await online(db, onlineInput(db, { date: '2026-10-30', name: 'Ocupado', email: 'x@example.com', phone: '918000000' }));
  const input = bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: FRIDAY, time: '10:00', name: 'Cliente Fixo', phone: '919000000', repeat: { everyWeeks: 1, count: 4 } });
  const s = await bookings.createSeries(db, input, { now: NOW });
  assert.equal(s.created.length, 3);
  assert.deepEqual(s.skipped.map((x) => x.date), ['2026-10-30']);
  assert.ok(s.created.every((r) => r.series_id === s.seriesId));
  await expectHttp(() => bookings.validateManualInput({ serviceId: 1, date: FRIDAY, time: '10:00', name: 'X', repeat: { everyWeeks: 9, count: 2 } }), 400);

  const ids = await bookings.cancelSeriesFrom(db, s.created[1].id, NOW);
  assert.equal(ids.length, 2);
  assert.equal((await db.get('SELECT status FROM bookings WHERE id = ?', s.created[0].id)).status, 'confirmed');
});
