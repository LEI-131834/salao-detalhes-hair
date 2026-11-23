'use strict';
// Acentos e carateres especiais (UTF-8): os nomes saem da API, do email e da lista de clientes tal como entraram.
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
const clients = require('../src/services/clients');
const { buildConfirmationEmail } = require('../src/jobs/clientEmails');
const { testDb, at, onlineInput } = require('./helpers');

const NAMES = ['Cláudia Ação', 'Inês Müller', 'João Conceição', 'Ângela Óscar', 'Zoë O’Brien'];

test('nomes com acentos: ficam iguais na marcação, no email e na lista de clientes (sem "�")', async () => {
  const db = await testDb();
  clock.setClock(at('2026-10-12', '08:00'));
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let i = 0;
    for (const name of NAMES) {
      const { serviceId } = onlineInput(db);
      const { slots } = await (await fetch(`${base}/api/availability/slots?serviceId=${serviceId}&barberId=any&date=2026-10-16`)).json();
      assert.ok(slots.length > i * 4, 'há horas livres para o teste');
      const r = await fetch(`${base}/api/bookings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', Origin: base },
        body: JSON.stringify({ ...onlineInput(db, { date: '2026-10-16', time: slots[i * 4], name, phone: `91000000${i}`, email: `acentos${i}@example.com` }), consent: true }),
      });
      const data = await r.json();
      assert.equal(r.status, 201, JSON.stringify(data));
      const row = await db.get('SELECT * FROM bookings WHERE id = ?', data.booking.id);
      assert.equal(row.customer_name, name, 'guardado tal como entrou');
      assert.ok(!row.customer_name.includes('�'));
      const manage = await (await fetch(`${base}/api/manage/${row.public_token}`)).json();
      assert.equal(manage.booking.customerName, name, 'devolvido tal como foi guardado');
      const mail = buildConfirmationEmail({ ...row, approval: 'accepted' });
      assert.ok(mail.text.includes(`Olá ${name.split(' ')[0]}!`) && mail.html.includes(name.split(' ')[0]), 'o email tem o nome certo');
      assert.ok(!mail.text.includes('�') && !mail.html.includes('�'));
      i++;
    }
    const list = (await clients.listClients(db, { now: at('2026-10-20', '12:00') })).map((c) => c.name).sort();
    assert.deepEqual(list, [...NAMES].sort());
    assert.ok(list.every((n) => !n.includes('�')));
    // Um nome já estragado (com o "�") não é guardado: pede-se para escrever de novo
    const { slots: free } = await (await fetch(`${base}/api/availability/slots?serviceId=${onlineInput(db).serviceId}&barberId=any&date=2026-10-17`)).json();
    const bad = await fetch(`${base}/api/bookings`, {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', Origin: base },
      body: JSON.stringify({ ...onlineInput(db, { date: '2026-10-17', time: free[0], name: 'Cl�udia', phone: '910000099', email: 'estragado@example.com' }), consent: true }),
    });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).fields.name, /carateres inválidos/);
    assert.equal((await db.get("SELECT COUNT(*) AS n FROM bookings WHERE customer_phone = '910000099'")).n, 0, 'nada foi guardado');
    // A resposta declara UTF-8, para o browser não adivinhar
    assert.match((await fetch(`${base}/api/services`)).headers.get('content-type'), /charset=utf-8/i);
    assert.match((await fetch(`${base}/`)).headers.get('content-type'), /charset=utf-8/i);
  } finally {
    server.close();
    clock.resetClock();
  }
});
