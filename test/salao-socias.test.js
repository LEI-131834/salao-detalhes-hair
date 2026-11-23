'use strict';
// Pedidos do salão: as duas cabeleireiras são donas (veem tudo), a cliente não escolhe a cabeleireira
// e cada visita pode ter fotos (evolução dos tratamentos), que só a gestão vê.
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
const extras = require('../src/services/extras');
const { buildConfirmationEmail } = require('../src/jobs/clientEmails');
const { testDb, at, serviceId, onlineInput } = require('./helpers');

const NOW = at('2026-10-12', '08:00');
const AFTER = at('2026-10-20', '12:00');
const manual = (db, body) => bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', ...body }), { source: 'manual', now: NOW });

// JPEG mínimo válido para os testes (começa por FF D8 FF)
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7), Buffer.from([0xff, 0xd9])]).toString('base64')}`;

async function serve(db) {
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, cookie, csrf } = {}) => fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const login = async (body) => {
    const r = await call('/api/admin/login', { method: 'POST', body });
    const data = await r.json();
    assert.equal(r.status, 200, JSON.stringify(data));
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const as = (path, opts = {}) => call(path, { ...opts, cookie, csrf: data.csrfToken });
    as.who = data;
    return as;
  };
  return { server, call, login };
}

test('duas donas: cada uma entra com a palavra-passe da gestão, fica com o seu nome e vê tudo', async () => {
  const db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  const ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  await admin.updateBarber(db, ana, { name: 'Ana', isOwner: true });
  assert.deepEqual((await admin.listBarbers(db)).filter((b) => b.isOwner).map((b) => b.name).sort(), ['Ana', 'Rui']);

  clock.setClock(AFTER);
  const { server, login, call } = await serve(db);
  try {
    const anaS = await login({ barberId: ana, password: 'palavra-passe-da-dona' });
    const ruiS = await login({ barberId: rui, password: 'palavra-passe-da-dona' });
    assert.deepEqual([anaS.who.role, anaS.who.name, anaS.who.barberId], ['owner', 'Ana', ana]);
    assert.deepEqual([ruiS.who.role, ruiS.who.name, ruiS.who.barberId], ['owner', 'Rui', rui]);
    // Palavra-passe errada continua a falhar, mesmo escolhendo uma dona
    assert.equal((await call('/api/admin/login', { method: 'POST', body: { barberId: ana, password: 'errada' } })).status, 401);

    // As duas veem as marcações e as fichas uma da outra, e entram nas definições
    const daAna = await manual(db, { name: 'Cliente da Ana', phone: '916000111', barberId: ana, time: '11:00' });
    const doRui = await manual(db, { name: 'Cliente do Rui', phone: '916000222', barberId: rui, time: '12:00' });
    for (const s of [anaS, ruiS]) {
      for (const b of [daAna, doRui]) assert.equal((await s(`/api/admin/clients/${encodeURIComponent(clients.clientKey(b))}`)).status, 200);
      assert.equal((await s('/api/admin/extras')).status, 200, 'definições só de dona');
    }
    // /me mantém quem entrou
    const me = await (await anaS('/api/admin/me')).json();
    assert.deepEqual([me.role, me.name], ['owner', 'Ana']);
  } finally {
    server.close();
    clock.resetClock();
  }
});

test('sem escolha de cabeleireira (por defeito): o pedido é "sem preferência" mesmo que traga uma, e o email não fala nela', async () => {
  const db = await testDb();
  await db.run("UPDATE settings SET value = '0' WHERE key = 'barber_choice_enabled'");
  assert.equal((await extras.getExtras(db)).chooseBarber, false);
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;

  clock.setClock(NOW);
  const { server, call } = await serve(db);
  try {
    const cfg = await (await call('/api/config')).json();
    assert.equal(cfg.features.chooseBarber, false);
    const r = await call('/api/bookings', { method: 'POST', body: { ...onlineInput(db, { date: '2026-10-16', time: '10:00', barberId: rui }), consent: true } });
    const data = await r.json();
    assert.equal(r.status, 201, JSON.stringify(data));
    assert.equal(data.booking.noPreference, true, 'o salão atribui');
    const row = await db.get('SELECT * FROM bookings WHERE id = ?', data.booking.id);
    assert.equal(row.no_preference, 1);
    assert.ok(row.barber_id, 'fica com uma cabeleireira atribuída na gestão');
    const mail = buildConfirmationEmail({ ...row, approval: 'accepted' });
    assert.ok(!/Cabeleireira/.test(mail.text), 'o email não tem a linha da cabeleireira');

    // Com a opção ligada, volta a valer a escolha da cliente
    await extras.updateExtras(db, { chooseBarber: true });
    const r2 = await call('/api/bookings', { method: 'POST', body: { ...onlineInput(db, { date: '2026-10-16', time: '15:00', barberId: rui, name: 'Outra Cliente', phone: '917000999', email: 'outra@example.com' }), consent: true } });
    const d2 = await r2.json();
    assert.equal(r2.status, 201, JSON.stringify(d2));
    assert.deepEqual([d2.booking.noPreference, d2.booking.barberId], [false, rui]);
  } finally {
    server.close();
    clock.resetClock();
  }
});

test('fotos das visitas: guardar, ver na ficha, apagar; a cabeleireira só nas suas clientes; sem acesso fora da gestão', async () => {
  const db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  const ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  clock.setClock(AFTER);
  const { server, login, call } = await serve(db);
  try {
    const owner = await login({ password: 'palavra-passe-da-dona' });
    assert.equal((await owner(`/api/admin/barbers/${ana}/password`, { method: 'PUT', body: { password: 'tesoura-da-ana-2026' } })).status, 200);
    const anaS = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });
    const mine = await manual(db, { name: 'Cliente da Ana', phone: '916000111', barberId: ana, time: '11:00' });
    const theirs = await manual(db, { name: 'Cliente do Rui', phone: '916000222', barberId: rui, time: '12:00' });

    // A Ana junta uma foto à visita dela
    const r = await anaS(`/api/admin/bookings/${mine.id}/photos`, { method: 'POST', body: { image: JPEG } });
    assert.equal(r.status, 201);
    const { photos } = await r.json();
    assert.equal(photos.length, 1);
    // Aparece no histórico da ficha
    const card = (await (await anaS(`/api/admin/clients/${encodeURIComponent(clients.clientKey(mine))}`)).json()).client;
    assert.deepEqual(card.history.find((h) => h.id === mine.id).photos.map((p) => p.id), [photos[0].id]);
    // A imagem abre na gestão (sem cache partilhada)...
    const img = await anaS(photos[0].url);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/jpeg');
    assert.match(img.headers.get('cache-control'), /private/);
    // ...mas não sem sessão
    assert.equal((await call(photos[0].url)).status, 401);

    // Na visita do Rui, a Ana não pode; a dona pode
    assert.equal((await anaS(`/api/admin/bookings/${theirs.id}/photos`, { method: 'POST', body: { image: JPEG } })).status, 404);
    const own = await (await owner(`/api/admin/bookings/${theirs.id}/photos`, { method: 'POST', body: { image: JPEG } })).json();
    assert.equal((await anaS(own.photos[0].url)).status, 404, 'a Ana não vê a foto da cliente do Rui');
    assert.equal((await anaS(`/api/admin/photos/${own.photos[0].id}`, { method: 'DELETE' })).status, 404);

    // Visita que ainda não começou: não há foto de "como ficou"
    const future = await manual(db, { name: 'Cliente da Ana', phone: '916000111', barberId: ana, date: '2026-10-28', time: '11:00' });
    assert.equal((await anaS(`/api/admin/bookings/${future.id}/photos`, { method: 'POST', body: { image: JPEG } })).status, 400);

    // Ficheiros que não são JPEG são recusados
    for (const image of ['data:image/png;base64,iVBORw0KGgo=', 'olá', `data:image/jpeg;base64,${Buffer.from('não é jpeg nenhum, só texto com mais de cem bytes '.repeat(3)).toString('base64')}`, null]) {
      assert.equal((await anaS(`/api/admin/bookings/${mine.id}/photos`, { method: 'POST', body: { image } })).status, 400);
    }
    // No máximo 6 por visita
    for (let i = 1; i < 6; i++) assert.equal((await anaS(`/api/admin/bookings/${mine.id}/photos`, { method: 'POST', body: { image: JPEG } })).status, 201);
    assert.equal((await anaS(`/api/admin/bookings/${mine.id}/photos`, { method: 'POST', body: { image: JPEG } })).status, 400);

    // Apagar
    const del = await (await anaS(`/api/admin/photos/${photos[0].id}`, { method: 'DELETE' })).json();
    assert.equal(del.photos.length, 5);
    assert.equal((await anaS(photos[0].url)).status, 404);
  } finally {
    server.close();
    clock.resetClock();
  }
});

test('atualização: uma base de dados antiga (versão 15) ganha a coluna das donas, as fotos e a opção da cabeleireira', async () => {
  const { openDb } = require('../src/db');
  const { tempDbFile } = require('./helpers');
  const file = tempDbFile();
  let db = await testDb(file);
  // Como estava antes desta versão
  await db.run('ALTER TABLE sessions DROP COLUMN owner_as');
  await db.run('DROP TABLE visit_photos');
  await db.run("DELETE FROM settings WHERE key = 'barber_choice_enabled'");
  await db.run("UPDATE settings SET value = '15' WHERE key = 'schema_version'");
  db.close();

  db = await openDb(file);
  const cols = (await db.all('PRAGMA table_info(sessions)')).map((c) => c.name);
  assert.ok(cols.includes('owner_as'), 'sessions.owner_as');
  assert.ok(await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'visit_photos'"), 'tabela visit_photos');
  assert.equal((await db.get("SELECT value FROM settings WHERE key = 'barber_choice_enabled'")).value, '0', 'a cliente não escolhe, por defeito');
  db.close();
});
