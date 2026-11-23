'use strict';
// Stock de produtos: quantidades, entradas e saídas com histórico, aviso de "a acabar" e permissões.
const bcrypt = require('bcryptjs');
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('palavra-passe-da-dona', 4);
process.env.SESSION_SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';
process.env.BASE_URL = 'http://localhost:3000';
process.env.NODE_ENV = 'test';
process.env.TRUST_PROXY = '';
process.env.ADMIN_PATH = '/gestao';
process.env.CALLMEBOT_APIKEY = '';
process.env.RESEND_API_KEY = '';
process.env.PLANO_STOCK = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const clock = require('../src/lib/clock');
const admin = require('../src/services/admin');
const stock = require('../src/services/stock');
const { testDb, at, expectHttp } = require('./helpers');

const NOW = at('2026-10-12', '08:00');

test('produto novo: o stock inicial fica registado e não há dois produtos com o mesmo nome', async () => {
  const db = await testDb();
  const p = await stock.createProduct(db, { name: '  Oxidante 20 vol ', unit: 'frasco', quantity: 6, minQuantity: 2, cost: '4,50' }, { now: NOW });
  assert.deepEqual([p.name, p.unit, p.quantity, p.minQuantity, p.costCents, p.low], ['Oxidante 20 vol', 'frasco', 6, 2, 450, false]);
  const moves = await stock.listMoves(db, p.id);
  assert.deepEqual(moves.map((m) => [m.kind, m.delta, m.quantityAfter, m.note]), [['entrada', 6, 6, 'Stock inicial']]);
  await expectHttp(() => stock.createProduct(db, { name: 'oxidante 20 VOL' }), 409);
  // Sem quantidade inicial não há movimento
  const q = await stock.createProduct(db, { name: 'Máscara nutritiva' });
  assert.deepEqual((await stock.listMoves(db, q.id)), []);
  // Campos inválidos
  for (const bad of [{ name: 'x' }, { name: 'Tinta', unit: 'metros' }, { name: 'Tinta', quantity: -1 }, { name: 'Tinta', quantity: 'muitos' }, { name: 'Tinta', minQuantity: 1.5 }, { name: 'Tinta', cost: 'barato' }]) {
    await expectHttp(() => stock.createProduct(db, bad), 400);
  }
});

test('usei / chegou / vendi / contei: contas certas, histórico e nunca fica negativo', async () => {
  const db = await testDb();
  const p = await stock.createProduct(db, { name: 'Tinta 6.3', unit: 'tubo', quantity: 10, minQuantity: 3 }, { now: NOW });
  let r = await stock.addMove(db, p.id, { kind: 'uso', quantity: 4, note: 'Raiz da Helena' }, { now: NOW });
  assert.equal(r.product.quantity, 6);
  r = await stock.addMove(db, p.id, { kind: 'venda', quantity: 1 }, { now: NOW });
  assert.equal(r.product.quantity, 5);
  r = await stock.addMove(db, p.id, { kind: 'entrada', quantity: 5 }, { now: NOW });
  assert.equal(r.product.quantity, 10);
  // Contagem: acerta o total (aqui são 8, ou seja, -2)
  r = await stock.addMove(db, p.id, { kind: 'ajuste', quantity: 8 }, { now: NOW });
  assert.equal(r.product.quantity, 8);
  assert.deepEqual((await stock.listMoves(db, p.id)).slice(0, 2).map((m) => [m.kind, m.delta, m.quantityAfter]), [['ajuste', -2, 8], ['entrada', 5, 10]]);
  assert.equal((await stock.listMoves(db, p.id)).find((m) => m.kind === 'uso').note, 'Raiz da Helena');

  // Não deixa tirar mais do que há
  await expectHttp(() => stock.addMove(db, p.id, { kind: 'uso', quantity: 9 }), 400);
  assert.equal((await stock.listProducts(db)).products[0].quantity, 8, 'nada mudou');
  // Quantidades e tipos inválidos
  for (const bad of [{ kind: 'uso', quantity: 0 }, { kind: 'uso', quantity: -3 }, { kind: 'uso', quantity: 1.5 }, { kind: 'uso', quantity: 'x' }, { kind: 'ajuste', quantity: -1 }, { kind: 'roubo', quantity: 1 }, {}]) {
    await expectHttp(() => stock.addMove(db, p.id, bad), 400);
  }
  await expectHttp(() => stock.addMove(db, 99999, { kind: 'uso', quantity: 1 }), 404);
  // Contar 0 é válido (acabou)
  r = await stock.addMove(db, p.id, { kind: 'ajuste', quantity: 0 }, { now: NOW });
  assert.deepEqual([r.product.quantity, r.product.out], [0, true]);
});

test('aviso de "a acabar": só quando o produto passa para o mínimo, não em cada saída', async () => {
  const db = await testDb();
  const p = await stock.createProduct(db, { name: 'Champô', unit: 'frasco', quantity: 5, minQuantity: 2 }, { now: NOW });
  let r = await stock.addMove(db, p.id, { kind: 'uso', quantity: 2 });
  assert.deepEqual([r.product.quantity, r.product.low, r.becameLow], [3, false, false]);
  r = await stock.addMove(db, p.id, { kind: 'uso', quantity: 1 });
  assert.deepEqual([r.product.quantity, r.product.low, r.becameLow], [2, true, true], 'chegou ao mínimo: avisa');
  r = await stock.addMove(db, p.id, { kind: 'uso', quantity: 1 });
  assert.deepEqual([r.product.quantity, r.becameLow], [1, false], 'já estava a acabar: não volta a avisar');
  r = await stock.addMove(db, p.id, { kind: 'entrada', quantity: 10 });
  assert.equal(r.product.low, false);
  // Sem mínimo definido nunca avisa
  const q = await stock.createProduct(db, { name: 'Pente', quantity: 1 });
  assert.equal((await stock.addMove(db, q.id, { kind: 'uso', quantity: 1 })).becameLow, false);
  assert.equal((await stock.listProducts(db)).summary.low, 0);
});

test('lista: resumo com produtos, a acabar e valor em stock; apagar tira da lista mas guarda o histórico', async () => {
  const db = await testDb();
  const a = await stock.createProduct(db, { name: 'Tinta 7.1', unit: 'tubo', quantity: 3, minQuantity: 3, cost: '5' }, { now: NOW });
  await stock.createProduct(db, { name: 'Oxidante', unit: 'frasco', quantity: 10, minQuantity: 2, cost: '2,50' }, { now: NOW });
  const l = await stock.listProducts(db);
  assert.deepEqual(l.products.map((p) => p.name), ['Oxidante', 'Tinta 7.1'], 'por ordem alfabética');
  assert.deepEqual([l.summary.count, l.summary.low, l.summary.valueCents], [2, 1, 3 * 500 + 10 * 250]);
  await stock.updateProduct(db, a.id, { name: 'Tinta 7.1 (cinza)', unit: 'tubo', minQuantity: 1, cost: '' });
  assert.equal((await stock.listProducts(db)).products.find((p) => p.id === a.id).costCents, null);
  await stock.deleteProduct(db, a.id);
  assert.equal((await stock.listProducts(db)).products.length, 1);
  await expectHttp(() => stock.addMove(db, a.id, { kind: 'uso', quantity: 1 }), 404);
  assert.ok((await db.get('SELECT COUNT(*) AS n FROM stock_moves WHERE product_id = ?', a.id)).n >= 1, 'o histórico fica');
  // Pode voltar a criar um produto com o nome de um apagado
  await stock.createProduct(db, { name: 'Tinta 7.1 (cinza)' });
});

test('rotas: a equipa vê o stock e regista usos; só a dona cria, edita e apaga produtos; sem sessão não há acesso', async () => {
  const db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  const ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  clock.setClock(NOW);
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
    return (path, opts = {}) => call(path, { ...opts, cookie, csrf: data.csrfToken });
  };
  try {
    assert.equal((await (await call('/api/config')).json()).features.stock, true);
    assert.equal((await call('/api/admin/stock')).status, 401, 'sem sessão');

    const owner = await login({ password: 'palavra-passe-da-dona' });
    assert.equal((await owner(`/api/admin/barbers/${ana}/password`, { method: 'PUT', body: { password: 'tesoura-da-ana-2026' } })).status, 200);
    const anaS = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });

    const made = await owner('/api/admin/stock/products', { method: 'POST', body: { name: 'Tinta 6.3', unit: 'tubo', quantity: 4, minQuantity: 2, cost: '5,20' } });
    assert.equal(made.status, 201);
    const { product } = await made.json();
    // A Ana vê e regista o que usou...
    const seen = await (await anaS('/api/admin/stock')).json();
    assert.deepEqual([seen.products.length, seen.summary.count], [1, 1]);
    const used = await anaS(`/api/admin/stock/products/${product.id}/moves`, { method: 'POST', body: { kind: 'uso', quantity: 3, note: 'Retoque' } });
    assert.equal(used.status, 201);
    assert.equal((await used.json()).product.low, true);
    const hist = (await (await anaS(`/api/admin/stock/products/${product.id}/moves`)).json()).moves;
    assert.deepEqual([hist[0].kind, hist[0].by, hist[0].note], ['uso', 'Ana', 'Retoque']);
    // ...mas não cria, edita nem apaga produtos
    assert.equal((await anaS('/api/admin/stock/products', { method: 'POST', body: { name: 'Outro' } })).status, 403);
    assert.equal((await anaS(`/api/admin/stock/products/${product.id}`, { method: 'PUT', body: { name: 'Mudado' } })).status, 403);
    assert.equal((await anaS(`/api/admin/stock/products/${product.id}`, { method: 'DELETE' })).status, 403);
    // Erros de pedido: 400/404/409, nunca 500
    assert.equal((await owner(`/api/admin/stock/products/${product.id}/moves`, { method: 'POST', body: { kind: 'uso', quantity: 99 } })).status, 400);
    assert.equal((await owner('/api/admin/stock/products/99999/moves', { method: 'POST', body: { kind: 'uso', quantity: 1 } })).status, 404);
    assert.equal((await owner('/api/admin/stock/products/abc/moves', { method: 'POST', body: { kind: 'uso', quantity: 1 } })).status, 400);
    assert.equal((await owner('/api/admin/stock/products', { method: 'POST', body: { name: 'tinta 6.3' } })).status, 409);
    assert.equal((await owner(`/api/admin/stock/products/${product.id}`, { method: 'PUT', body: { name: 'Tinta 6.3 pro', unit: 'tubo', minQuantity: 1 } })).status, 200);
    assert.equal((await owner(`/api/admin/stock/products/${product.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await (await owner('/api/admin/stock')).json()).products.length, 0);
  } finally {
    server.close();
    clock.resetClock();
  }
});

test('produtos por visita: desconta do stock, aparece na ficha da cliente, desfaz-se e respeita as permissões', async () => {
  const bookings = require('../src/services/bookings');
  const clients = require('../src/services/clients');
  const { serviceId } = require('./helpers');
  const db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  const ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  const manual = (body) => bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-09', time: '10:00', ...body }), { source: 'manual', now: at('2026-10-05', '08:00') });
  const mine = await manual({ name: 'Cliente da Ana', phone: '916000111', barberId: ana, time: '11:00' });
  const theirs = await manual({ name: 'Cliente do Rui', phone: '916000222', barberId: rui, time: '12:00' });
  const tinta = await stock.createProduct(db, { name: 'Tinta 6.3', unit: 'tubo', quantity: 5, minQuantity: 2 }, { now: NOW });

  clock.setClock(at('2026-10-12', '12:00'));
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

    // A Ana usa 2 tubos na visita dela: o stock desce e a ficha mostra-o
    const r = await anaS(`/api/admin/bookings/${mine.id}/products`, { method: 'POST', body: { productId: tinta.id, quantity: 2 } });
    assert.equal(r.status, 201);
    const data = await r.json();
    assert.deepEqual([data.product.quantity, data.products.map((p) => [p.name, p.quantity])], [3, [['Tinta 6.3', 2]]]);
    const card = await clients.getClient(db, clients.clientKey(mine), { now: at('2026-10-12', '12:00') });
    assert.deepEqual(card.history.find((h) => h.id === mine.id).products.map((p) => [p.name, p.unit, p.quantity]), [['Tinta 6.3', 'tubo', 2]]);
    // Passa para o mínimo: o produto fica "a acabar"
    assert.equal((await anaS(`/api/admin/bookings/${mine.id}/products`, { method: 'POST', body: { productId: tinta.id, quantity: 1 } })).status, 201);
    assert.equal((await stock.listProducts(db)).products[0].low, true);

    // Não pode na visita de outra cabeleireira; nem mais do que há; nem produtos inventados
    assert.equal((await anaS(`/api/admin/bookings/${theirs.id}/products`, { method: 'POST', body: { productId: tinta.id, quantity: 1 } })).status, 404);
    assert.equal((await owner(`/api/admin/bookings/${theirs.id}/products`, { method: 'POST', body: { productId: tinta.id, quantity: 50 } })).status, 400);
    assert.equal((await owner(`/api/admin/bookings/${theirs.id}/products`, { method: 'POST', body: { productId: 99999, quantity: 1 } })).status, 404);
    assert.equal((await owner(`/api/admin/bookings/${theirs.id}/products`, { method: 'POST', body: { quantity: 1 } })).status, 404);
    assert.equal((await owner('/api/admin/bookings/99999/products', { method: 'POST', body: { productId: tinta.id, quantity: 1 } })).status, 404);

    // Desfazer devolve ao stock; a Ana não desfaz o da visita de outra
    const used = (await (await anaS(`/api/admin/bookings/${mine.id}/products`, { method: 'POST', body: { productId: tinta.id, quantity: 1 } })).json()).products;
    assert.equal((await stock.listProducts(db)).products[0].quantity, 1);
    const last = used[used.length - 1];
    assert.equal((await anaS(`/api/admin/bookings/${theirs.id}/products/${last.id}`, { method: 'DELETE' })).status, 404);
    const del = await anaS(`/api/admin/bookings/${mine.id}/products/${last.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).products.length, 2, 'o uso desfeito sai da visita');
    assert.equal((await stock.listProducts(db)).products[0].quantity, 2, 'e a quantidade volta ao stock');
    assert.equal((await anaS(`/api/admin/bookings/${mine.id}/products/${last.id}`, { method: 'DELETE' })).status, 404, 'não se desfaz duas vezes');
  } finally {
    server.close();
    clock.resetClock();
  }
});
