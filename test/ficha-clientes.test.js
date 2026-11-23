'use strict';
// Ficha de cliente do salão: alergias, cor/fórmula, notas, última visita, pedidos por aceitar e
// nota por visita; a cabeleireira só mexe nas fichas e visitas das suas clientes.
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
const clients = require('../src/services/clients');
const { testDb, at, serviceId, onlineInput, expectHttp } = require('./helpers');

const NOW = at('2026-10-12', '08:00');
const AFTER = at('2026-10-20', '12:00');
const manual = (db, body) => bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', ...body }), { source: 'manual', now: NOW });

test('ficha: alergias, cor/fórmula e notas guardam-se juntas; tudo vazio apaga a ficha', async () => {
  const db = await testDb();
  const row = await manual(db, { name: 'Marta Lopes', phone: '913000111' });
  const key = clients.clientKey(row);

  await clients.setClientNotes(db, key, { allergies: ' Alergia a PPD ', formula: 'Raiz 6.3 + 20 vol, 35 min', notes: 'Prefere de manhã' }, AFTER);
  let card = await clients.getClient(db, key, { now: AFTER });
  assert.deepEqual([card.allergies, card.formula, card.notes], ['Alergia a PPD', 'Raiz 6.3 + 20 vol, 35 min', 'Prefere de manhã']);
  const item = (await clients.listClients(db, { now: AFTER })).find((c) => c.key === key);
  assert.deepEqual([item.hasAlert, item.hasNotes], [true, true], 'a lista assinala alergias e notas');

  // Só a cor/fórmula: continua com ficha, mas sem alerta
  await clients.setClientNotes(db, key, { formula: 'Madeixas 9.1' }, AFTER);
  assert.equal((await clients.listClients(db, { now: AFTER })).find((c) => c.key === key).hasAlert, false);

  // Compatibilidade: um texto simples continua a ser as notas
  await clients.setClientNotes(db, key, 'Só notas', AFTER);
  card = await clients.getClient(db, key, { now: AFTER });
  assert.deepEqual([card.notes, card.formula, card.allergies], ['Só notas', '', '']);

  await clients.setClientNotes(db, key, { notes: '  ', formula: '', allergies: '' }, AFTER);
  assert.equal((await clients.getClient(db, key, { now: AFTER })).notes, '');
  assert.equal(await db.get('SELECT 1 AS x FROM client_notes WHERE client_key = ?', key), undefined, 'tudo vazio apaga a linha');
});

test('ficha: última visita ("há 4 dias"), pedidos por aceitar à parte e nota por visita no histórico', async () => {
  const db = await testDb();
  await db.run("UPDATE settings SET value = '1' WHERE key = 'require_approval'");
  const done = await manual(db, { name: 'Rita Sá', phone: '914000222' });
  const key = clients.clientKey(done);
  // Um pedido do site (por aceitar) para depois da visita
  const req = await bookings.createBooking(db, bookings.validatePublicInput({ ...onlineInput(db, { date: '2026-10-23', time: '11:00', name: 'Rita Sá', email: 'rita@example.com', phone: '914000222' }), consent: true }), { source: 'online', now: NOW });
  assert.equal(req.approval, 'pending');

  const card = await clients.getClient(db, key, { now: AFTER });
  assert.equal(card.visits, 1, 'o pedido por aceitar não conta como visita');
  assert.equal(card.lastVisitAgo, 'há 4 dias');
  assert.equal(card.history.find((h) => h.id === req.id).state, 'pending');
  assert.equal(card.history.find((h) => h.id === done.id).state, 'done');

  const saved = await clients.setVisitNote(db, done.id, '  Raiz 6.3 + 20 vol, 35 min  ');
  assert.equal(saved.notes, 'Raiz 6.3 + 20 vol, 35 min');
  assert.equal((await clients.getClient(db, key, { now: AFTER })).history.find((h) => h.id === done.id).notes, 'Raiz 6.3 + 20 vol, 35 min');
  assert.equal((await clients.setVisitNote(db, done.id, '')).notes, '');
  await expectHttp(() => clients.setVisitNote(db, 99999, 'x'), 404);
});

test('ficha: "há X" em dias, semanas e meses', async () => {
  const db = await testDb();
  const row = await manual(db, { name: 'Ana Dias', phone: '915000333' });
  const key = clients.clientKey(row);
  for (const [date, expected] of [['2026-10-16', 'hoje'], ['2026-10-17', 'ontem'], ['2026-10-21', 'há 5 dias'], ['2026-11-12', 'há 4 semanas'], ['2027-01-20', 'há 3 meses']]) {
    assert.equal((await clients.getClient(db, key, { now: at(date, '12:00') })).lastVisitAgo, expected, date);
  }
});

test('a cabeleireira só abre a ficha e mexe nas visitas das suas clientes; a dona vê todas', async () => {
  const db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  const ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  clock.setClock(AFTER);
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

    const mine = await manual(db, { name: 'Cliente da Ana', phone: '916000111', barberId: ana, time: '11:00' });
    const theirs = await manual(db, { name: 'Cliente do Rui', phone: '916000222', barberId: rui, time: '12:00' });

    // Ficha: a Ana abre a sua cliente e grava; a do Rui não existe para ela
    assert.equal((await anaS(`/api/admin/clients/${encodeURIComponent(clients.clientKey(mine))}`)).status, 200);
    assert.equal((await anaS(`/api/admin/clients/${encodeURIComponent(clients.clientKey(mine))}/notes`, { method: 'PUT', body: { allergies: 'Sensível a amoníaco', formula: '7.1', notes: '' } })).status, 200);
    assert.equal((await anaS(`/api/admin/clients/${encodeURIComponent(clients.clientKey(theirs))}`)).status, 404);
    assert.equal((await anaS(`/api/admin/clients/${encodeURIComponent(clients.clientKey(theirs))}/notes`, { method: 'PUT', body: { notes: 'x' } })).status, 404);
    assert.deepEqual((await (await anaS('/api/admin/clients')).json()).clients.map((c) => c.name), ['Cliente da Ana']);

    // Nota da visita: a dela sim, a do Rui não; a dona mexe em ambas
    assert.equal((await anaS(`/api/admin/bookings/${mine.id}/visit-note`, { method: 'PUT', body: { notes: 'Retoque de raiz' } })).status, 200);
    assert.equal((await anaS(`/api/admin/bookings/${theirs.id}/visit-note`, { method: 'PUT', body: { notes: 'x' } })).status, 404);
    assert.equal((await owner(`/api/admin/bookings/${theirs.id}/visit-note`, { method: 'PUT', body: { notes: 'Brushing' } })).status, 200);

    const card = (await (await owner(`/api/admin/clients/${encodeURIComponent(clients.clientKey(mine))}`)).json()).client;
    assert.deepEqual([card.allergies, card.formula, card.history[0].notes], ['Sensível a amoníaco', '7.1', 'Retoque de raiz']);
  } finally {
    server.close();
    clock.resetClock();
  }
});

test('lista de clientes por páginas: sem repetir nem faltar ninguém, com o total e a pesquisa', async () => {
  const db = await testDb();
  // 5 clientes com marcações em horas diferentes (a mais recente primeiro na lista)
  for (let i = 0; i < 5; i++) await manual(db, { name: `Cliente ${i}`, phone: `91700000${i}`, time: ["10:00", "11:00", "15:00", "16:00", "17:00"][i] });
  const all = await clients.listClients(db, { now: AFTER });
  assert.equal(all.length, 5);
  assert.equal(await clients.countClients(db, {}), 5);

  const p1 = await clients.listClients(db, { now: AFTER, limit: 2, offset: 0 });
  const p2 = await clients.listClients(db, { now: AFTER, limit: 2, offset: 2 });
  const p3 = await clients.listClients(db, { now: AFTER, limit: 2, offset: 4 });
  assert.deepEqual([p1.length, p2.length, p3.length], [2, 2, 1]);
  assert.deepEqual([...p1, ...p2, ...p3].map((c) => c.key), all.map((c) => c.key), 'as páginas juntas são a lista inteira, pela mesma ordem');
  assert.deepEqual(await clients.listClients(db, { now: AFTER, limit: 2, offset: 10 }), [], 'depois do fim, vazio');

  // A pesquisa conta e pagina só o que encontra
  assert.equal(await clients.countClients(db, { q: 'cliente 3' }), 1);
  assert.equal(await clients.countClients(db, { q: '9170000' }), 5);
  assert.equal(await clients.countClients(db, { q: 'ninguém assim' }), 0);
});
