'use strict';
// Serviços com grupo (ex.: "Corte", "Cor") e descrição curta: guardam-se, aparecem às clientes e são opcionais.
const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('../src/services/admin');
const { testDb, expectHttp } = require('./helpers');

test('serviço com grupo e descrição: cria, altera e lista; sem eles continua a funcionar', async () => {
  const db = await testDb();
  const s = await admin.createService(db, { name: 'Madeixas', durationMin: 120, price: '60', category: '  Cor ', description: 'Luzes naturais, com tonalização' });
  assert.deepEqual([s.category, s.description], ['Cor', 'Luzes naturais, com tonalização']);
  const u = await admin.updateService(db, s.id, { name: 'Madeixas', durationMin: 120, price: '60', category: 'Cor', description: '' });
  assert.equal(u.description, '');
  const plain = await admin.createService(db, { name: 'Lavagem', durationMin: 15, price: '5' });
  assert.deepEqual([plain.category, plain.description], ['', '']);
  const listed = (await admin.listServices(db)).find((x) => x.id === s.id);
  assert.equal(listed.category, 'Cor');
  const long = await admin.createService(db, { name: 'Teste', durationMin: 30, price: '10', category: 'x'.repeat(50), description: 'y'.repeat(200) });
  assert.ok(long.category.length <= 30 && long.description.length <= 90, 'textos compridos são cortados');
});

test('grupos: ordenar muda a ordem dos serviços; eliminar passa os serviços para "sem grupo" sem os apagar', async () => {
  const db = await testDb();
  const mk = (name, category) => admin.createService(db, { name, durationMin: 30, price: '10', category });
  await mk('Corte A', 'Corte'); await mk('Cor A', 'Cor'); await mk('Corte B', 'Corte'); await mk('Sem grupo A', ''); await mk('Trat A', 'Tratamentos');
  // Os 4 serviços de teste de fábrica não têm grupo: ficam no fim
  assert.deepEqual((await admin.listServiceGroups(db)).map((g) => [g.name, g.count]), [['Corte', 2], ['Cor', 1], ['Tratamentos', 1]]);

  const r = await admin.reorderServiceGroups(db, ['Tratamentos', 'Cor', 'Corte']);
  assert.deepEqual(r.groups.map((g) => g.name), ['Tratamentos', 'Cor', 'Corte']);
  const names = r.services.map((s) => s.name);
  assert.deepEqual(names.slice(0, 4), ['Trat A', 'Cor A', 'Corte A', 'Corte B'], 'serviços de cada grupo juntos; dentro do grupo, mesma ordem');
  assert.ok(names.indexOf('Sem grupo A') > names.indexOf('Corte B'), 'os sem grupo ficam no fim');

  await expectHttp(() => admin.reorderServiceGroups(db, ['Cor', 'Corte']), 400); // faltou um grupo
  await expectHttp(() => admin.reorderServiceGroups(db, ['Cor', 'Corte', 'Tratamentos', 'Cor']), 400);
  await expectHttp(() => admin.reorderServiceGroups(db, ['Cor', 'Corte', 'Inventado']), 400);

  const total = (await admin.listServices(db, { includeInactive: true })).length;
  const del = await admin.deleteServiceGroup(db, 'Corte');
  assert.equal(del.moved, 2);
  assert.deepEqual(del.groups.map((g) => g.name), ['Tratamentos', 'Cor']);
  assert.equal(del.services.length, total, 'nenhum serviço foi apagado');
  assert.equal(del.services.find((s) => s.name === 'Corte A').category, '');
  await expectHttp(() => admin.deleteServiceGroup(db, 'Corte'), 404);
  await expectHttp(() => admin.deleteServiceGroup(db, ''), 400);
});

test('mudar o grupo de um serviço: vai para o fim do novo grupo e a ordem dos grupos não muda', async () => {
  const db = await testDb();
  const mk = (name, category) => admin.createService(db, { name, durationMin: 30, price: '10', category });
  const a = await mk('Cor A', 'Cor'); await mk('Corte A', 'Corte'); const b = await mk('Cor B', 'Cor'); const x = await mk('Corte X', 'Corte');
  const upd = (s, category) => admin.updateService(db, s.id, { name: s.name, durationMin: 30, price: '10', category, description: '' });
  const order = async () => (await admin.listServices(db, { includeInactive: true })).filter((s) => s.category).map((s) => `${s.category}:${s.name}`);
  const groups = async () => (await admin.listServiceGroups(db)).map((g) => g.name);

  assert.deepEqual(await groups(), ['Cor', 'Corte']);
  // Um serviço de Corte passa a Cor: vai para o fim de Cor; os grupos continuam Cor, Corte
  await upd(x, 'Cor');
  assert.deepEqual(await groups(), ['Cor', 'Corte']);
  assert.deepEqual(await order(), ['Cor:Cor A', 'Cor:Cor B', 'Cor:Corte X', 'Corte:Corte A']);
  // O primeiro serviço de Cor passa a Corte: a ordem dos grupos não troca
  await upd(a, 'Corte');
  assert.deepEqual(await groups(), ['Cor', 'Corte'], 'Cor continua primeiro, mesmo que o seu primeiro serviço tenha saído');
  assert.deepEqual((await order()).filter((s) => s.startsWith('Corte:')).pop(), 'Corte:Cor A', 'foi para o fim do grupo Corte');
  // Para um grupo novo: fica depois dos que já existem
  await upd(b, 'Noivas');
  assert.deepEqual(await groups(), ['Cor', 'Corte', 'Noivas']);
  // Sem grupo: vai para o fim de tudo
  await upd(b, '');
  const all = (await admin.listServices(db, { includeInactive: true })).map((s) => s.name);
  assert.equal(all.indexOf('Cor B') > all.indexOf('Cor A'), true);
  assert.deepEqual(await groups(), ['Cor', 'Corte']);
});
