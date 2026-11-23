'use strict';
// Editar uma marcação na Gestão: mudar hora, serviço e dados da cliente, com os mesmos avisos de
// conflito da marcação manual (a própria marcação nunca conta como conflito).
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
const { testDb, at } = require('./helpers');

const FRIDAY = '2026-10-16'; // horário de teste: 09:30–19:00 com pausa 13:00–14:30
let server, base, H;

test.before(async () => {
  const db = await testDb();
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
const create = async (time, name) => (await (await admin('/api/admin/bookings', {
  method: 'POST', body: { serviceId: 1, date: FRIDAY, time, name, phone: '912000111' },
})).json()).booking;

test('editar: muda hora, serviço e cliente; a própria marcação não conta como conflito', async () => {
  const b = await create('10:00', 'João Silva');

  // Só mudar o nome e as notas, na mesma hora: não há conflito consigo própria
  let r = await admin(`/api/admin/bookings/${b.id}`, {
    method: 'PUT', body: { serviceId: b.serviceId, date: FRIDAY, time: '10:00', name: 'João Santos', phone: '912000111', notes: 'Cor nude' },
  });
  assert.equal(r.status, 200);
  let { booking } = await r.json();
  assert.deepEqual([booking.id, booking.customerName, booking.notes, booking.time, booking.forcedOverlap], [b.id, 'João Santos', 'Cor nude', '10:00', false]);

  // Mudar a hora e o serviço: duração e preço passam a ser os do novo serviço
  r = await admin(`/api/admin/bookings/${b.id}`, {
    method: 'PUT', body: { serviceId: 2, date: FRIDAY, time: '15:00', name: 'João Santos', email: 'joao@example.com' },
  });
  assert.equal(r.status, 200);
  ({ booking } = await r.json());
  assert.equal(booking.time, '15:00');
  assert.equal(booking.serviceId, 2);
  assert.equal(booking.customerEmail, 'joao@example.com');
  assert.equal(booking.customerPhone, null);

  // A hora antiga ficou livre na página das clientes
  const slots = (await (await req(`/api/availability/slots?serviceId=1&date=${FRIDAY}`)).json()).slots;
  assert.ok(slots.includes('10:00'), 'a hora antiga volta a estar livre');

  // A agenda mostra a marcação alterada (uma só)
  const agenda = (await (await admin(`/api/admin/bookings?from=${FRIDAY}&to=${FRIDAY}`)).json()).bookings.filter((x) => x.id === b.id);
  assert.equal(agenda.length, 1);
  assert.equal(agenda[0].time, '15:00');
});

test('editar: sobreposição com outra marcação pede confirmação e pode ser forçada', async () => {
  await create('11:00', 'Maria Costa');
  const b = await create('16:30', 'Rita Lopes');
  const body = { serviceId: b.serviceId, date: FRIDAY, time: '11:00', name: 'Rita Lopes' };

  let r = await admin(`/api/admin/bookings/${b.id}`, { method: 'PUT', body });
  assert.equal(r.status, 409);
  const err = await r.json();
  assert.equal(err.canForce, true);
  assert.match(err.error, /Sobrepõe-se a outra marcação/);

  r = await admin(`/api/admin/bookings/${b.id}`, { method: 'PUT', body: { ...body, force: true } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).booking.forcedOverlap, true);
});

test('editar: marcação apagada, dados inválidos e sem sessão', async () => {
  const b = await create('17:30', 'Ana Dias');
  assert.equal((await admin(`/api/admin/bookings/${b.id}`, { method: 'DELETE' })).status, 200);
  const body = { serviceId: b.serviceId, date: FRIDAY, time: '17:30', name: 'Ana Dias' };
  assert.equal((await admin(`/api/admin/bookings/${b.id}`, { method: 'PUT', body })).status, 404);

  const c = await create('18:00', 'Inês Rocha');
  assert.equal((await admin(`/api/admin/bookings/${c.id}`, { method: 'PUT', body: { ...body, name: '' } })).status, 400);
  assert.equal((await req(`/api/admin/bookings/${c.id}`, { method: 'PUT', body })).status, 401);
});
