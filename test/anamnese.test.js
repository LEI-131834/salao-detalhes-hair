'use strict';
// Ficha de anamnese capilar: validação, ligação à ficha de cliente (telemóvel/email) e rotas.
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
const anamneseDef = require('../src/lib/anamnese');
const anamnese = require('../src/services/anamnese');
const bookings = require('../src/services/bookings');
const clients = require('../src/services/clients');
const { testDb, at, serviceId, expectHttp } = require('./helpers');

const NOW = at('2026-10-12', '08:00');
const AFTER = at('2026-10-20', '12:00');

const base = { nome: 'Joana Lima', email: 'Joana@Example.com', telemovel: '918 765 432', alergias: ['A cosméticos', 'Outra alergia: PPD'], alergias_desc: 'Tinta: comichão', sintomas: ['Comichão', 'Caspa'], preocupacao: 'Sim', nascimento: '1991-05-04' };

test('as 4 páginas e as perguntas todas do questionário estão definidas', () => {
  assert.deepEqual(anamneseDef.SECTIONS.map((s) => s.title), ['Dados pessoais', 'Motivo da consulta e evolução', 'Histórico de saúde, alimentação e família', 'Cuidados e hábitos capilares']);
  assert.equal(anamneseDef.SECTIONS.reduce((n, s) => n + s.questions.length, 0), 9 + 9 + 24 + 9);
  const ids = anamneseDef.SECTIONS.flatMap((s) => s.questions.map((q) => q.id));
  assert.equal(new Set(ids).size, ids.length, 'ids únicos');
});

test('validar: limpa o texto, recusa opções inventadas e combinações com «Nenhum»', () => {
  const ok = anamneseDef.validate({ ...base, nome: '  Joana   Lima ', inexistente: 'x', motivo_principal: 'Queda​ de cabelo' });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.answers.nome, 'Joana Lima');
  assert.equal(ok.answers.inexistente, undefined);
  assert.equal(ok.answers.motivo_principal, 'Queda de cabelo');
  assert.deepEqual(ok.answers.alergias, ['A cosméticos', 'Outra alergia: PPD']);

  assert.ok(anamneseDef.validate({ ...base, sintomas: ['Nenhum', 'Caspa'] }).errors.length, '«Nenhum» não se combina');
  assert.ok(anamneseDef.validate({ ...base, preocupacao: 'Talvez' }).errors.length, 'opção inventada');
  assert.ok(anamneseDef.validate({ ...base, sintomas: ['Voar'] }).errors.length);
  assert.ok(anamneseDef.validate({ ...base, nascimento: '2999-01-01' }).errors.length, 'data no futuro');
  assert.ok(anamneseDef.validate({ ...base, nome: '' }).errors.length, 'nome obrigatório');
  assert.ok(anamneseDef.validate({ ...base, nome: 'Cl�udia' }).errors.length, 'acentos estragados');
  assert.deepEqual(anamneseDef.validate(null).answers, {});
});

test('enviar: exige consentimento, email válido e telemóvel português', async () => {
  const db = await testDb();
  await expectHttp(() => anamnese.submit(db, { answers: base }, NOW), 400);
  await expectHttp(() => anamnese.submit(db, { answers: { ...base, email: 'sem-arroba' }, consent: true }, NOW), 400);
  await expectHttp(() => anamnese.submit(db, { answers: { ...base, telemovel: '123' }, consent: true }, NOW), 400);
  await expectHttp(() => anamnese.submit(db, { answers: { ...base, nome: '' }, consent: true }, NOW), 400);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM anamnese')).n, 0);
});

test('enviar: cliente nova fica na lista de clientes e a ficha liga-se a ela', async () => {
  const db = await testDb();
  const r = await anamnese.submit(db, { answers: base, consent: true }, NOW);
  assert.equal(r.key, 'p:918765432');
  const list = await clients.listClients(db, { now: AFTER });
  assert.deepEqual(list.map((c) => [c.name, c.phone, c.email]), [['Joana Lima', '918765432', 'joana@example.com']]);
  const card = await clients.getClient(db, r.key, { now: AFTER });
  assert.equal(card.birthday, '4 de maio de 1991');
  const a = await anamnese.latestForKey(db, r.key);
  assert.equal(a.versions, 1);
  assert.deepEqual(a.alerts, ['Alergias: A cosméticos, Outra alergia: PPD (Tinta: comichão)']);
  const dados = a.sections.find((s) => s.id === 'dados');
  assert.ok(dados.items.some((i) => i.label === 'Data de nascimento' && i.value === '04/05/1991'));
  // Responder outra vez guarda uma versão nova; a mais recente é a que se mostra
  await anamnese.submit(db, { answers: { ...base, preocupacao: 'Não', alergias: ['Não tenho alergias conhecidas'] }, consent: true }, NOW);
  const b = await anamnese.latestForKey(db, r.key);
  assert.equal(b.versions, 2);
  assert.deepEqual(b.alerts, []);
  assert.equal(await clients.countClients(db, {}), 1, 'não cria cliente duplicada');
});

test('enviar: junta-se à cliente que já tem marcações (por telemóvel ou por email)', async () => {
  const db = await testDb();
  const withPhone = await bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', name: 'Joana L.', phone: '918765432', email: 'joana@example.com' }), { source: 'manual', now: NOW });
  const byPhone = await anamnese.submit(db, { answers: base, consent: true }, NOW);
  assert.equal(byPhone.key, clients.clientKey(withPhone));
  // Só email na ficha, mas a marcação tem telemóvel: encontra-a pelo email
  const byEmail = await anamnese.submit(db, { answers: { ...base, telemovel: '' }, consent: true }, NOW);
  assert.equal(byEmail.key, clients.clientKey(withPhone));
  assert.equal(await clients.countClients(db, {}), 1);
  assert.equal((await anamnese.latestForKey(db, byPhone.key)).versions, 2);

  // Cliente que marcou só com email
  const onlyEmail = await bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '11:00', name: 'Rita Dias', email: 'rita@example.com' }), { source: 'manual', now: NOW });
  const r = await anamnese.submit(db, { answers: { ...base, nome: 'Rita Dias', email: 'rita@example.com', telemovel: '' }, consent: true }, NOW);
  assert.equal(r.key, clients.clientKey(onlyEmail));
  assert.equal(await anamnese.latestForKey(db, 'p:900000000'), null, 'quem não preencheu não tem ficha');
});

test('rotas: perguntas e envio públicos; a ficha aparece na ficha de cliente da gestão', async () => {
  const db = await testDb();
  clock.setClock(AFTER);
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, cookie, csrf } = {}) => fetch(host + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: host, ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  try {
    const page = await fetch(`${host}/ficha`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Ficha de anamnese capilar/);
    const def = await (await call('/api/ficha')).json();
    assert.equal(def.sections.length, 4);
    assert.ok(def.sections[2].optional);

    assert.equal((await call('/api/ficha', { method: 'POST', body: { answers: base } })).status, 400, 'sem consentimento');
    // Um envio grande (muitas respostas longas) passa o limite normal de 10 kb
    const long = Object.fromEntries(anamneseDef.SECTIONS.flatMap((s) => s.questions.filter((q) => q.type === 'long').map((q) => [q.id, 'x'.repeat(590)])));
    const sent = await call('/api/ficha', { method: 'POST', body: { answers: { ...base, ...long }, consent: true } });
    assert.equal(sent.status, 201);
    assert.equal((await call('/api/ficha', { method: 'POST', body: { answers: base, consent: true }, })).status, 201);

    const login = await call('/api/admin/login', { method: 'POST', body: { password: 'palavra-passe-da-dona' } });
    const data = await login.json();
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const owner = (path) => call(path, { cookie, csrf: data.csrfToken });
    const { client } = await (await owner('/api/admin/clients/p:918765432')).json();
    assert.equal(client.name, 'Joana Lima');
    assert.equal(client.anamnese.versions, 2);
    assert.ok(client.anamnese.sections.length >= 3);
    assert.equal((await call('/api/admin/clients/p:918765432')).status, 401, 'sem sessão não se vê');
    assert.equal((await call('/api/ficha/dados')).status, 404);
  } finally {
    server.close();
    clock.resetClock?.();
  }
});

test('link pessoal: a ficha fica sempre na cliente do link, mesmo com outro telemóvel ou sem telemóvel', async () => {
  const db = await testDb();
  // Cliente importada sem email (como as do Google Contactos)
  await db.run("INSERT INTO client_contacts (client_key, name, phone, email, birthday, source, created_at) VALUES ('p:910000111', 'Marta Exemplo', '910000111', NULL, NULL, 'google', ?)", NOW.toISOString());
  const token = await anamnese.linkTokenFor(db, 'p:910000111', NOW);
  assert.equal(await anamnese.linkTokenFor(db, 'p:910000111', NOW), token, 'é sempre o mesmo link');
  assert.deepEqual(await anamnese.prefillForToken(db, token), { nome: 'Marta Exemplo', telemovel: '910000111', email: '' });

  // Escreve o número do marido: fica na Marta, não cria outra cliente
  const r = await anamnese.submit(db, { answers: { ...base, nome: 'Marta E.', telemovel: '918765432', email: 'marta@example.com' }, consent: true, token }, NOW);
  assert.equal(r.key, 'p:910000111');
  // Sem telemóvel: também fica na Marta
  const r2 = await anamnese.submit(db, { answers: { ...base, telemovel: '' }, consent: true, token }, NOW);
  assert.equal(r2.key, 'p:910000111');
  assert.equal(await clients.countClients(db, {}), 1, 'sem clientes repetidas');
  assert.equal((await anamnese.latestForKey(db, 'p:910000111')).versions, 2);
  const card = await clients.getClient(db, 'p:910000111', { now: AFTER });
  assert.deepEqual([card.phone, card.email, card.birthday], ['910000111', 'marta@example.com', '4 de maio de 1991'], 'completa o que faltava, sem trocar o telemóvel');

  await expectHttp(() => anamnese.submit(db, { answers: base, consent: true, token: 'x'.repeat(20) }, NOW), 404);
  await expectHttp(() => anamnese.prefillForToken(db, '../../etc'), 404);
});

test('link pessoal: rotas (página, dados preenchidos e o link na ficha da gestão)', async () => {
  const db = await testDb();
  await db.run("INSERT INTO client_contacts (client_key, name, phone, email, birthday, source, created_at) VALUES ('p:910000111', 'Marta Exemplo', '910000111', NULL, NULL, 'google', ?)", NOW.toISOString());
  clock.setClock(AFTER);
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, cookie, csrf } = {}) => fetch(host + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: host, ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  try {
    const login = await call('/api/admin/login', { method: 'POST', body: { password: 'palavra-passe-da-dona' } });
    const data = await login.json();
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { client } = await (await call('/api/admin/clients/p:910000111', { cookie, csrf: data.csrfToken })).json();
    assert.match(client.fichaUrl, /^http:\/\/localhost:3000\/ficha\/[A-Za-z0-9_-]{16,64}$/);
    const path = new URL(client.fichaUrl).pathname;
    const token = path.split('/').pop();
    const page = await fetch(host + path);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Ficha de anamnese capilar/);
    const def = await (await call(`/api/ficha?t=${token}`)).json();
    assert.deepEqual(def.prefill, { nome: 'Marta Exemplo', telemovel: '910000111', email: '' });
    assert.equal((await call('/api/ficha?t=nao-existe-este-codigo')).status, 404);
    const sent = await call('/api/ficha', { method: 'POST', body: { answers: { ...base, telemovel: '' }, consent: true, token } });
    assert.equal(sent.status, 201);
    assert.equal((await anamnese.latestForKey(db, 'p:910000111')).versions, 1);
  } finally {
    server.close();
    clock.resetClock?.();
  }
});

test('privacidade: fala da ficha de anamnese e dos dados de saúde', async () => {
  const db = await testDb();
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    const html = await (await fetch(`http://127.0.0.1:${server.address().port}/privacidade`)).text();
    assert.match(html, /ficha de anamnese capilar/);
  } finally { server.close(); }
});

test('primeira marcação: com a opção ligada, quem marca pela primeira vez tem de preencher a ficha antes', async () => {
  const db = await testDb();
  clock.setClock(NOW);
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(host + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: host }, body: JSON.stringify(body) });
  const book = (extra = {}) => ({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', name: 'Joana Lima', email: 'joana@example.com', phone: '918765432', consent: true, ...extra });
  try {
    // Desligado (por defeito): marca sem ficha
    assert.equal((await post('/api/bookings', book({ time: '09:30' }))).status, 201);
    await db.run('DELETE FROM bookings');

    await db.run("INSERT INTO settings (key, value) VALUES ('ficha_required', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
    const features = (await (await fetch(`${host}/api/config`)).json()).features;
    assert.equal(features.fichaFirstBooking, true);

    // Primeira vez e sem ficha: pede a ficha e não cria a marcação
    const first = await post('/api/bookings', book());
    assert.equal(first.status, 422);
    const data = await first.json();
    assert.deepEqual([data.code, data.needsFicha], ['FICHA_REQUIRED', true]);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM bookings')).n, 0);

    // Preenche a ficha com o mesmo telemóvel e email: já pode marcar
    assert.equal((await post('/api/ficha', { answers: { nome: 'Joana Lima', email: 'joana@example.com', telemovel: '918765432' }, consent: true })).status, 201);
    assert.equal((await post('/api/bookings', book())).status, 201);

    // Quem já tem marcações (mesmo sem ficha) não é obrigada
    await db.run('DELETE FROM anamnese');
    assert.equal((await post('/api/bookings', book({ time: '11:00' }))).status, 201, 'já tem marcação');
    // Outra pessoa, nova: é obrigada
    const other = await post('/api/bookings', book({ name: 'Rita Dias', email: 'rita@example.com', phone: '961112233', time: '15:00' }));
    assert.equal(other.status, 422);
    // Ficha só com o email igual ao da marcação também vale
    assert.equal((await post('/api/ficha', { answers: { nome: 'Rita Dias', email: 'RITA@example.com' }, consent: true })).status, 201);
    assert.equal((await post('/api/bookings', book({ name: 'Rita Dias', email: 'rita@example.com', phone: '961112233', time: '15:00' }))).status, 201);
  } finally {
    server.close();
    clock.resetClock();
  }
});
