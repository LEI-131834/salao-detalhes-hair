'use strict';
// Opção "As clientes veem os preços": desligada, a área da cliente e os emails não mostram preços; a gestão vê-os.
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
const bookings = require('../src/services/bookings');
const clientEmails = require('../src/jobs/clientEmails');
const { testDb, at, serviceId } = require('./helpers');

const NOW = at('2026-10-12', '08:00');

async function withServer(db, fn) {
  clock.setClock(NOW);
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const host = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, cookie, csrf } = {}) => fetch(host + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: host, ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  try { await fn(call); } finally { server.close(); clock.resetClock(); }
}

test('por defeito as clientes veem os preços', async () => {
  const db = await testDb();
  await withServer(db, async (call) => {
    const services = (await (await call('/api/services')).json()).services;
    assert.ok(services[0].priceLabel && services[0].priceCents > 0);
    assert.equal((await (await call('/api/config')).json()).features.showPrices, true);
  });
});

test('desligado: a API pública não leva preços, a gestão continua a vê-los e a opção guarda-se', async () => {
  const db = await testDb();
  await withServer(db, async (call) => {
    const login = await call('/api/admin/login', { method: 'POST', body: { password: 'palavra-passe-da-dona' } });
    const data = await login.json();
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const owner = (path, opts = {}) => call(path, { ...opts, cookie, csrf: data.csrfToken });

    const put = await owner('/api/admin/extras', { method: 'PUT', body: { showPrices: false } });
    assert.equal(put.status, 200);
    assert.equal((await put.json()).settings.showPrices, false);

    const pub = await (await call('/api/services')).json();
    assert.ok(pub.services.length);
    for (const s of pub.services) assert.deepEqual([s.priceLabel, s.priceCents], [undefined, undefined]);
    assert.equal(pub.services[0].durationMin > 0, true, 'a duração fica');
    assert.equal((await (await call('/api/config')).json()).features.showPrices, false);

    // Uma marcação: a página da cliente (link do email) também não leva o preço
    const row = await bookings.createBooking(db, bookings.validateManualInput({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', name: 'Rita Dias', email: 'rita@example.com' }), { source: 'manual', now: NOW });
    const manage = await (await call(`/api/manage/${row.public_token}`)).json();
    assert.equal(manage.booking.serviceName, 'Corte');
    assert.equal(manage.booking.priceLabel, undefined);
    assert.equal(manage.booking.priceCents, undefined);

    // A gestão vê os preços
    const adm = await (await owner('/api/admin/services')).json();
    assert.ok(adm.services[0].priceLabel);

    // Os emails não têm o preço; ligado outra vez, têm
    const sent = [];
    const sendEmail = async (m) => { sent.push(m); return { status: 'sent' }; };
    await clientEmails.sendConfirmation(db, row, { sendEmail, whatsApp: { enabled: false } });
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0].text, /Preço/);
    assert.doesNotMatch(sent[0].text, /12,00/);

    await owner('/api/admin/extras', { method: 'PUT', body: { showPrices: true } });
    await clientEmails.sendConfirmation(db, row, { changed: true, sendEmail, whatsApp: { enabled: false } });
    assert.match(sent[1].text, /Preço/);
    assert.equal((await (await call('/api/services')).json()).services[0].priceLabel != null, true);
  });
});
