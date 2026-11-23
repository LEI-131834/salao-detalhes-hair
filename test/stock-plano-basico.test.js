'use strict';
// Plano básico (sem PLANO_STOCK): o stock de produtos está escondido e o servidor recusa-o mesmo à força.
const bcrypt = require('bcryptjs');
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('palavra-passe-da-dona', 4);
process.env.SESSION_SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';
process.env.BASE_URL = 'http://localhost:3000';
process.env.NODE_ENV = 'test';
process.env.TRUST_PROXY = '';
process.env.ADMIN_PATH = '/gestao';
process.env.CALLMEBOT_APIKEY = '';
process.env.RESEND_API_KEY = '';
delete process.env.PLANO_STOCK;

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const clock = require('../src/lib/clock');
const { testDb, at } = require('./helpers');

test('plano básico: o stock não aparece na configuração e todas as rotas respondem 403', async () => {
  const db = await testDb();
  clock.setClock(at('2026-10-12', '08:00'));
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, cookie, csrf } = {}) => fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  try {
    assert.equal((await (await call('/api/config')).json()).features.stock, false);
    const r = await call('/api/admin/login', { method: 'POST', body: { password: 'palavra-passe-da-dona' } });
    const data = await r.json();
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const owner = (path, opts = {}) => call(path, { ...opts, cookie, csrf: data.csrfToken });
    for (const [method, path, body] of [
      ['GET', '/api/admin/stock'], ['POST', '/api/admin/stock/products', { name: 'Tinta' }], ['PUT', '/api/admin/stock/products/1', { name: 'Tinta' }],
      ['DELETE', '/api/admin/stock/products/1'], ['POST', '/api/admin/stock/products/1/moves', { kind: 'uso', quantity: 1 }], ['GET', '/api/admin/stock/products/1/moves'],
    ]) {
      assert.equal((await owner(path, { method, body })).status, 403, `${method} ${path}`);
    }
  } finally {
    server.close();
    clock.resetClock();
  }
});
