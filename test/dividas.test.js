'use strict';
// "Ficou a dever": a marcação não entra na caixa, a cliente fica marcada (ficha, lista e "quem deve")
// até pagar; pagar tira a marca; a cabeleireira só vê as dívidas das suas marcações.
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
const bookings = require('../src/services/bookings');
const checkout = require('../src/services/checkout');
const clients = require('../src/services/clients');
const { testDb, at, serviceId, expectHttp } = require('./helpers');

const NOW = at('2026-10-12', '08:00');
const AFTER = at('2026-10-20', '12:00');
const manual = (db, body) => bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', ...body }), { source: 'manual', now: NOW });

test('ficou a dever: marca a cliente sem entrar na caixa, e pagar tira a marca', async () => {
  const db = await testDb();
  const row = await manual(db, { name: 'Marta Lopes', phone: '913000111' });
  const key = clients.clientKey(row);

  const b = await checkout.owe(db, row.id, { amount: '12,50' });
  assert.deepEqual([b.owed.cents, b.owed.label, b.paid], [1250, b.owed.label, null], 'fica a dever e não fica paga');

  const card = await clients.getClient(db, key, { now: AFTER });
  assert.equal(card.owedCents, 1250);
  assert.ok(card.owedLabel);
  assert.ok(card.history.find((h) => h.id === row.id).owedLabel);
  const item = (await clients.listClients(db, { now: AFTER })).find((c) => c.key === key);
  assert.equal(item.owedCents, 1250, 'a lista assinala quem deve');

  const debts = await clients.listDebtors(db);
  assert.deepEqual([debts.totalCents, debts.clients.length, debts.clients[0].name, debts.clients[0].visits.length], [1250, 1, 'Marta Lopes', 1]);

  // Pagar mais tarde tira a marca
  const paid = await checkout.pay(db, row.id, { method: 'mbway' }, AFTER);
  assert.equal(paid.owed, null);
  assert.ok(paid.paid);
  assert.equal((await clients.listDebtors(db)).clients.length, 0);
  assert.equal((await clients.getClient(db, key, { now: AFTER })).owedCents, 0);
});

test('ficou a dever: sem valor usa o preço; valor inválido, marcação paga ou inexistente são recusados; dá para tirar a marca', async () => {
  const db = await testDb();
  const row = await manual(db, { name: 'Rita Sá', phone: '914000222' });
  const b = await checkout.owe(db, row.id, {});
  assert.equal(b.owed.cents, row.priceCents ?? (await db.get('SELECT price_cents FROM bookings WHERE id = ?', row.id)).price_cents);

  await expectHttp(() => checkout.owe(db, row.id, { amount: 'abc' }), 400);
  await expectHttp(() => checkout.owe(db, row.id, { amount: '0' }), 400);
  await expectHttp(() => checkout.owe(db, 99999, {}), 404);

  assert.equal((await checkout.clearOwed(db, row.id)).owed, null, 'perdoar tira a marca sem registar pagamento');
  assert.equal((await db.get('SELECT paid_at FROM bookings WHERE id = ?', row.id)).paid_at, null);

  await checkout.pay(db, row.id, { method: 'dinheiro' }, AFTER);
  await expectHttp(() => checkout.owe(db, row.id, {}), 400); // já paga
});
