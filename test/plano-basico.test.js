'use strict';
// Plano básico (sem PLANO_EXTRAS): página de apresentação, galeria, fidelização e vales ficam
// desligados e não se conseguem ligar; os vários serviços continuam a poder ser escolhidos.
delete process.env.PLANO_EXTRAS;
const test = require('node:test');
const assert = require('node:assert/strict');
const extras = require('../src/services/extras');
const { testDb, expectHttp } = require('./helpers');

test('plano básico: os extras ficam desligados mesmo que estejam ligados na base de dados', async () => {
  const db = await testDb();
  for (const k of ['landing_enabled', 'loyalty_enabled', 'vouchers_enabled']) await db.run("UPDATE settings SET value = '1' WHERE key = ?", k);
  const x = await extras.getExtras(db);
  assert.equal(x.plan, 'basico');
  assert.deepEqual([x.landing, x.loyalty, x.vouchers], [false, false, false]);
});

test('plano básico: não se ligam a página, a fidelização nem os vales; os vários serviços sim', async () => {
  const db = await testDb();
  await expectHttp(() => extras.updateExtras(db, { loyalty: true }), 403);
  await expectHttp(() => extras.updateExtras(db, { landing: true }), 403);
  await expectHttp(() => extras.updateExtras(db, { vouchers: true }), 403);
  await expectHttp(() => extras.updateExtras(db, { about: 'Texto' }), 403);
  assert.equal((await extras.updateExtras(db, { multiService: false })).multiService, false);
  assert.equal((await extras.updateExtras(db, { multiService: true, loyalty: false })).multiService, true, 'desligar continua permitido');
});
