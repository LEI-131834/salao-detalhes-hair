'use strict';
// Importar fichas do Google Contactos ("Google CSV"): fichas novas, juntar às existentes, sem duplicar.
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
const { importContacts, parseCsv } = require('../src/services/contactsImport');
const { testDb, at, serviceId, expectHttp } = require('./helpers');

const NOW = at('2026-10-12', '08:00');
const AFTER = at('2026-10-20', '12:00');

const GOOGLE_CSV = [
  'First Name,Middle Name,Last Name,Birthday,Notes,E-mail 1 - Label,E-mail 1 - Value,Phone 1 - Label,Phone 1 - Value,Phone 2 - Label,Phone 2 - Value',
  'Maria,,Santos,1990-03-12,"Cabelo fino, gosta de franja",* myContacts,maria@example.com,Mobile,+351 913 000 555,,',
  'Ana,Rita,Costa,--07-21,,,ana@example.com,Mobile,912 345 678 ::: 213 456 789,,',
  '"Inês",,"Sousa",,"Notas com\nduas linhas",,,Work,+44 20 7946 0958,Mobile,96 111 2233',
  ',,,,,,,Mobile,919999999,,',
  'Ana,Rita,Costa,,,,,Mobile,912345678,,',
].join('\r\n');

test('CSV: aspas, vírgulas e mudanças de linha dentro dos campos', () => {
  const rows = parseCsv('a,b\r\n"x, y","linha 1\nlinha 2"\r\n"com ""aspas""",z', ',');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'linha 1\nlinha 2'], ['com "aspas"', 'z']]);
});

test('importar: fichas novas, junta às clientes que já existem, ignora linhas sem nome e não duplica', async () => {
  const db = await testDb();
  // A Maria já é cliente (tem uma marcação) e já tem notas na ficha
  const row = await bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', name: 'Maria Santos', phone: '913000555' }), { source: 'manual', now: NOW });
  await clients.setClientNotes(db, clients.clientKey(row), { notes: 'Notas que já estavam' }, NOW);

  const r = await importContacts(db, '﻿' + GOOGLE_CSV, NOW);
  assert.deepEqual(r, { total: 5, added: 2, updated: 1, skipped: 1, notes: 2 });

  const list = await clients.listClients(db, { now: AFTER });
  assert.deepEqual(list.map((c) => c.name).sort(), ['Ana Rita Costa', 'Inês Sousa', 'Maria Santos'], 'sem duplicados');
  assert.equal(await clients.countClients(db, {}), 3);
  const ana = list.find((c) => c.name === 'Ana Rita Costa');
  assert.deepEqual([ana.key, ana.phone, ana.email, ana.visits], ['p:912345678', '912345678', 'ana@example.com', 0]);
  assert.equal(list.find((c) => c.name === 'Inês Sousa').phone, '961112233', 'fica com o telemóvel português');

  // Ficha de uma importada sem marcações
  const card = await clients.getClient(db, 'p:912345678', { now: AFTER });
  assert.deepEqual([card.name, card.visits, card.history.length, card.birthday], ['Ana Rita Costa', 0, 0, '21 de julho']);
  const ines = await clients.getClient(db, 'p:961112233', { now: AFTER });
  assert.equal(ines.notes, 'Telefone: +44 20 7946 0958\n\nNotas com\nduas linhas', 'o número estrangeiro não se perde');
  // A Maria fica com o aniversário, mas as notas que já tinha não mudam
  const maria = await clients.getClient(db, clients.clientKey(row), { now: AFTER });
  assert.deepEqual([maria.birthday, maria.notes, maria.visits], ['12 de março de 1990', 'Notas que já estavam', 1]);
  // Pesquisa encontra as importadas
  assert.deepEqual((await clients.listClients(db, { q: 'sousa', now: AFTER })).map((c) => c.name), ['Inês Sousa']);

  // Importar outra vez não cria nada de novo
  const again = await importContacts(db, GOOGLE_CSV, NOW);
  assert.deepEqual([again.added, again.updated], [0, 3]);
  assert.equal(await clients.countClients(db, {}), 3);
});

test('importar: como o salão guarda os contactos (NIF no apelido, quem é na empresa, terra, número estrangeiro, repetidos)', async () => {
  const db = await testDb();
  const csv = [
    'First Name,Last Name,Organization Name,Organization Title,Notes,Phone 1 - Value,Address 1 - Formatted,Address 1 - City',
    'Marta Exemplo ,Contribuinte : 123456789,,,"01/01/25: Banho 7.1 «50€»",910 000 111,"vila exemplo\nPT",',
    'Joana ,Enfermeira,Mae da Marta ,,,,,',
    'Lia Teste,,,Franca ,raiz 7.1,+33 6 00 00 00 01,,',
    'Ines,,,,primeira,,,',
    'Ines,,,,segunda,,,',
  ].join('\n');
  const r = await importContacts(db, csv, NOW);
  assert.deepEqual([r.added, r.notes, r.skipped], [4, 4, 0]);
  const marta = await clients.getClient(db, 'p:910000111', { now: AFTER });
  assert.equal(marta.name, 'Marta Exemplo', 'o NIF não fica no nome');
  assert.equal(marta.notes, 'NIF: 123456789\nTerra: vila exemplo\n\n01/01/25: Banho 7.1 «50€»');
  const joana = await clients.getClient(db, 'n:joana enfermeira', { now: AFTER });
  assert.equal(joana.notes, 'Quem é: Mae da Marta');
  assert.equal((await clients.getClient(db, 'n:lia teste', { now: AFTER })).notes, 'Quem é: Franca\nTelefone: +33 6 00 00 00 01\n\nraiz 7.1');
  assert.equal((await clients.getClient(db, 'n:ines', { now: AFTER })).notes, 'primeira\n\nsegunda', 'repetidos juntam as notas');
});

test('importar: cabeçalhos em português e separador ";"; ficheiros que não são do Google são recusados', async () => {
  const db = await testDb();
  const pt = 'Nome próprio;Apelido;Telefone 1 - Valor;E-mail 1 - Valor\nJoana;Lima;918 765 432;joana@example.com';
  assert.deepEqual(await importContacts(db, pt, NOW), { total: 1, added: 1, updated: 0, skipped: 0, notes: 0 });
  assert.equal((await clients.listClients(db, { now: AFTER }))[0].name, 'Joana Lima');
  await expectHttp(() => importContacts(db, 'qualquer,coisa\n1,2', NOW), 400);
  await expectHttp(() => importContacts(db, '', NOW), 400);
  await expectHttp(() => importContacts(db, 'First Name\n', NOW), 400);
  await expectHttp(() => importContacts(db, null, NOW), 400);
});

test('rotas: só a dona importa; a cabeleireira não vê as importadas sem marcações com ela', async () => {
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

    assert.equal((await anaS('/api/admin/clients/import', { method: 'POST', body: { csv: GOOGLE_CSV } })).status, 403);
    assert.equal((await call('/api/admin/clients/import', { method: 'POST', body: { csv: GOOGLE_CSV } })).status, 401);
    const r = await owner('/api/admin/clients/import', { method: 'POST', body: { csv: GOOGLE_CSV } });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).added, 3);
    // Um ficheiro grande (mais de 10 kb) também passa
    const big = [GOOGLE_CSV.split('\r\n')[0], ...Array.from({ length: 400 }, (_, i) => `Cliente,,N${i},,,,c${i}@example.com,Mobile,91${String(1000000 + i).padStart(7, '0')},,`)].join('\n');
    const rb = await owner('/api/admin/clients/import', { method: 'POST', body: { csv: big } });
    assert.equal(rb.status, 200);
    assert.equal((await rb.json()).added, 400);

    assert.equal((await (await owner('/api/admin/clients')).json()).total, 403);
    assert.equal((await (await anaS('/api/admin/clients')).json()).total, 0, 'a cabeleireira só vê as clientes com marcações com ela');
    assert.equal((await anaS(`/api/admin/clients/${encodeURIComponent('p:912345678')}`)).status, 404);
    assert.equal((await owner(`/api/admin/clients/${encodeURIComponent('p:912345678')}`)).status, 200);
  } finally {
    server.close();
    clock.resetClock();
  }
});
