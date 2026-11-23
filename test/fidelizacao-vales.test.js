'use strict';
// Estes extras só existem no plano com extras (o plano básico tem testes próprios em plano-basico.test.js)
process.env.PLANO_EXTRAS = '1';
// Vários serviços na mesma marcação, cartão de fidelização, vales de oferta e definições ligar/desligar.
const test = require('node:test');
const assert = require('node:assert/strict');
const { testDb, at, serviceId, onlineInput, expectHttp } = require('./helpers');
const bookings = require('../src/services/bookings');
const availability = require('../src/services/availability');
const extras = require('../src/services/extras');
const loyalty = require('../src/services/loyalty');
const vouchers = require('../src/services/vouchers');
const checkout = require('../src/services/checkout');

const NOW = at('2026-10-12', '08:00');
const AFTER = at('2026-10-30', '20:00');
const online = (db, input, now = NOW) => bookings.createBooking(db, bookings.validatePublicInput({ ...input, consent: true }), { source: 'online', now });

test('vários serviços: duração e preço somados; desligado só aceita um', async () => {
  const db = await testDb();
  const corte = serviceId(db, 'Corte'); // 30 min, 12 €
  const barba = serviceId(db, 'Barba'); // 20 min, 8 €
  const row = await online(db, onlineInput(db, { serviceIds: [corte, barba] }));
  assert.equal(row.service_name, 'Corte + Barba');
  assert.equal(row.duration_min, 50);
  assert.equal(row.price_cents, 2000);
  assert.equal(row.service_ids, `${corte},${barba}`);
  // As horas livres usam a duração total
  const rows = await db.all('SELECT * FROM services WHERE id IN (?, ?)', corte, barba);
  const slots = await availability.getSlotsForDay(db, { date: '2026-10-16', service: rows, now: NOW });
  assert.ok(!slots.some((s) => s.time === '10:30'), '10:30 sobrepõe-se à marcação de 50 min');
  await extras.updateExtras(db, { multiService: false });
  await expectHttp(() => online(db, onlineInput(db, { serviceIds: [corte, barba], time: '15:00', email: 'b@example.com', phone: '913000001' })), 400);
});

test('fidelização: o corte n.º X é grátis; usar o corte grátis no pagamento e anular', async () => {
  const db = await testDb();
  await db.run("UPDATE settings SET value = '1' WHERE key = 'loyalty_enabled'"); // desligada por defeito
  await extras.updateExtras(db, { loyaltyEvery: 5 }); // 4 carimbos -> o 5.º é grátis
  const days = ['2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16'];
  // Cada marcação feita no próprio dia (o limite anti-abuso é de 3 marcações futuras por telemóvel)
  for (const d of days) await online(db, onlineInput(db, { date: d }), at(d, '08:00'));
  const five = await online(db, onlineInput(db, { date: '2026-10-17' }), at('2026-10-17', '07:00'));
  const card = await loyalty.loyaltyForBooking(db, five, at('2026-10-16', '20:00'));
  assert.deepEqual([card.need, card.stamps, card.available], [4, 4, 1]);

  const paid = await checkout.pay(db, five.id, { method: 'dinheiro', useLoyalty: true }, AFTER);
  assert.deepEqual([paid.paid.method, paid.paid.amountCents, paid.paid.loyaltyReward], ['fidelizacao', 0, true]);
  const after = await loyalty.loyaltyForBooking(db, five, AFTER);
  assert.deepEqual([after.stamps, after.available], [0, 0]);
  await checkout.unpay(db, five.id);
  assert.equal((await loyalty.loyaltyForBooking(db, five, AFTER)).available, 1, 'anular devolve o corte grátis');
  await extras.updateExtras(db, { loyalty: false });
  assert.equal((await loyalty.loyaltyForBooking(db, five, AFTER)).enabled, false);
});

test('vales de oferta: criar, usar com saldo, resto noutro método, anular pagamento devolve saldo', async () => {
  const db = await testDb();
  await db.run("UPDATE settings SET value = '1' WHERE key = 'vouchers_enabled'");
  const v = await vouchers.createVoucher(db, { amount: '20', recipient: 'Pai' }, NOW);
  assert.match(v.code, /^VO-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(v.expiresOn, '2027-10-12');
  const a = await online(db, onlineInput(db)); // 12 €
  const b = await online(db, onlineInput(db, { time: '15:00' })); // 12 €

  const pa = await checkout.pay(db, a.id, { voucherCode: v.code.toLowerCase() }, AFTER);
  assert.deepEqual([pa.paid.method, pa.paid.amountCents], ['vale', 1200]);
  assert.equal((await vouchers.getVoucher(db, v.code, AFTER)).balanceCents, 800);
  // Só restam 8 €: sem método para o resto, recusa
  await expectHttp(() => checkout.pay(db, b.id, { voucherCode: v.code }, AFTER), 400);
  const pb = await checkout.pay(db, b.id, { voucherCode: v.code, method: 'mbway' }, AFTER);
  assert.deepEqual([pb.paid.method, pb.paid.amountCents], ['mbway', 1200]);
  assert.equal((await vouchers.getVoucher(db, v.code, AFTER)).status, 'used');

  await checkout.unpay(db, b.id);
  assert.equal((await vouchers.getVoucher(db, v.code, AFTER)).balanceCents, 800);
  await vouchers.voidVoucher(db, v.id, AFTER);
  await expectHttp(() => checkout.pay(db, b.id, { voucherCode: v.code, method: 'mbway' }, AFTER), 400);
  await expectHttp(() => vouchers.createVoucher(db, { amount: '0' }, NOW), 400);
});
