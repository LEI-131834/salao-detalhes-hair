'use strict';
// Contas das cabeleireiras: cada um entra com a sua palavra-passe e só vê/mexe no que é dele; a dona vê tudo.
const bcrypt = require('bcryptjs');
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('palavra-passe-do-dona', 4);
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
const { testDb, at, serviceId } = require('./helpers');

let server, base, db, rui, ana, ze;

test.before(async () => {
  db = await testDb();
  rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  ze = (await admin.createBarber(db, { name: 'Zé' })).id;
  clock.setClock(at('2026-10-12', '10:00'));
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); clock.resetClock(); });

const req = (path, { method = 'GET', body, headers = {}, cookie } = {}) => fetch(base + path, {
  method,
  headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined,
});

/** Entra e devolve uma função para pedidos autenticados (cookie + token CSRF). */
async function login(body) {
  const r = await req('/api/admin/login', { method: 'POST', body });
  const data = await r.json();
  if (r.status !== 200) return { status: r.status, data };
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = (path, opts = {}) => req(path, { ...opts, cookie, headers: { 'X-CSRF-Token': data.csrfToken, ...(opts.headers || {}) } });
  return { status: 200, data, call, cookie };
}

const manual = (barberId, time) => ({ serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time, name: `Cliente ${time}`, barberId });

test('dona define a palavra-passe de uma cabeleireira; sem ela a cabeleireira não entra', async () => {
  const owner = await login({ password: 'palavra-passe-do-dona' });
  assert.equal(owner.data.role, 'owner');
  assert.equal(owner.data.name, 'Rui'); // a dona também é cabeleireira

  const sem = await login({ barberId: ana, password: 'qualquer coisa' });
  assert.equal(sem.status, 401);
  assert.match(sem.data.error, /ainda não tem acesso/);

  assert.equal((await owner.call(`/api/admin/barbers/${ana}/password`, { method: 'PUT', body: { password: 'curta' } })).status, 400);
  assert.equal((await owner.call(`/api/admin/barbers/${ana}/password`, { method: 'PUT', body: { password: 'tesoura-da-ana-2026' } })).status, 200);
  assert.equal((await owner.call(`/api/admin/barbers/${ze}/password`, { method: 'PUT', body: { password: 'navalha-do-ze-2026' } })).status, 200);
  assert.equal((await owner.call(`/api/admin/barbers/${rui}/password`, { method: 'PUT', body: { password: 'outra-coisa-qualquer' } })).status, 400);

  const team = await (await owner.call('/api/admin/barbers')).json();
  assert.deepEqual(team.barbers.map((b) => [b.name, b.hasAccess]), [['Rui', false], ['Ana', true], ['Zé', true]]);
  // A lista pública (e do "Quem é?") nunca diz quem tem acesso
  const pub = await (await req('/api/barbers')).json();
  assert.ok(pub.barbers.every((b) => !('hasAccess' in b)));

  assert.equal((await login({ barberId: ana, password: 'errada-errada-errada' })).status, 401);
  const a = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });
  assert.equal(a.status, 200);
  assert.deepEqual([a.data.role, a.data.barberId, a.data.name], ['barber', ana, 'Ana']);
  // A dona, escolhido no "Quem é?", entra com a palavra-passe da gestão
  assert.equal((await login({ barberId: rui, password: 'palavra-passe-do-dona' })).data.role, 'owner');
});

test('a cabeleireira só vê e mexe nas suas marcações e bloqueios', async () => {
  const owner = await login({ password: 'palavra-passe-do-dona' });
  const anaS = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });
  const zeS = await login({ barberId: ze, password: 'navalha-do-ze-2026' });

  const ofZe = (await (await owner.call('/api/admin/bookings', { method: 'POST', body: manual(ze, '10:00') })).json()).booking;
  // A Ana tenta marcar para o Zé: fica na agenda dela
  const ofAna = (await (await anaS.call('/api/admin/bookings', { method: 'POST', body: manual(ze, '11:00') })).json()).booking;
  assert.equal(ofAna.barberId, ana);

  const range = '/api/admin/bookings?from=2026-10-12&to=2026-10-18';
  assert.deepEqual((await (await anaS.call(range)).json()).bookings.map((b) => b.id), [ofAna.id]);
  assert.deepEqual((await (await zeS.call(range)).json()).bookings.map((b) => b.id), [ofZe.id]);
  assert.equal((await (await owner.call(range)).json()).bookings.length, 2);

  // Mexer na marcação de outro: não existe para ela
  assert.equal((await anaS.call(`/api/admin/bookings/${ofZe.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await anaS.call(`/api/admin/bookings/${ofZe.id}`, { method: 'PUT', body: manual(ana, '12:00') })).status, 404);
  assert.equal((await anaS.call(`/api/admin/bookings/${ofAna.id}`, { method: 'DELETE' })).status, 200);

  // Bloqueios: os dela e os do salão; não pode fechar o salão nem apagar os dos outros
  const shop = await (await owner.call('/api/admin/blocks', { method: 'POST', body: { kind: 'days', startDate: '2026-10-20' } })).json();
  const zeBlock = await (await owner.call('/api/admin/blocks', { method: 'POST', body: { kind: 'days', startDate: '2026-10-21', barberId: ze } })).json();
  const own = await (await anaS.call('/api/admin/blocks', { method: 'POST', body: { kind: 'days', startDate: '2026-10-22', barberId: '' } })).json();
  assert.equal(own.block.barberId, ana);
  const seen = (await (await anaS.call('/api/admin/blocks')).json()).blocks.map((b) => b.id);
  assert.deepEqual(seen.sort(), [shop.block.id, own.block.id].sort());
  assert.equal((await anaS.call(`/api/admin/blocks/${zeBlock.block.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await anaS.call(`/api/admin/blocks/${shop.block.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await anaS.call(`/api/admin/blocks/${own.block.id}`, { method: 'DELETE' })).status, 200);
});

test('a cabeleireira não mexe em serviços, equipa, horário, regras nem segurança', async () => {
  const s = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });
  const forbidden = [
    ['/api/admin/services', 'POST', { name: 'Novo', durationMin: 30, price: '10' }],
    [`/api/admin/barbers/${ze}`, 'PUT', { name: 'Zé' }],
    [`/api/admin/barbers/${ze}/password`, 'PUT', { password: 'tentativa-de-roubo' }],
    ['/api/admin/working-hours', 'PUT', { days: [] }],
    ['/api/admin/settings', 'PUT', { minNoticeMinutes: 0, maxAdvanceDays: 10 }],
    ['/api/admin/settings/require-approval', 'PUT', { enabled: true }],
    ['/api/admin/2fa/setup', 'POST'],
    ['/api/admin/notifications', 'GET'],
  ];
  for (const [path, method, body] of forbidden) {
    assert.equal((await s.call(path, { method, body })).status, 403, `${method} ${path}`);
  }
  // Pode ler o que precisa para trabalhar
  for (const path of ['/api/admin/services', '/api/admin/barbers', '/api/admin/working-hours', '/api/admin/settings']) {
    assert.equal((await s.call(path)).status, 200, path);
  }
});

test('a cabeleireira muda a sua palavra-passe; a dona pode tirar o acesso e desativar termina a sessão', async () => {
  const owner = await login({ password: 'palavra-passe-do-dona' });
  const z1 = await login({ barberId: ze, password: 'navalha-do-ze-2026' });
  const z2 = await login({ barberId: ze, password: 'navalha-do-ze-2026' }); // outro telemóvel
  assert.equal((await z1.call('/api/admin/password', { method: 'PUT', body: { current: 'errada', next: 'nova-navalha-do-ze' } })).status, 400);
  assert.equal((await z1.call('/api/admin/password', { method: 'PUT', body: { current: 'navalha-do-ze-2026', next: 'nova-navalha-do-ze' } })).status, 200);
  assert.equal((await z1.call('/api/admin/me')).status, 200);
  assert.equal((await z2.call('/api/admin/bookings?from=2026-10-12&to=2026-10-12')).status, 401, 'o outro telemóvel tem de voltar a entrar');
  assert.equal((await owner.call('/api/admin/bookings?from=2026-10-12&to=2026-10-12')).status, 200, 'a dona não é afetado');

  assert.equal((await owner.call(`/api/admin/barbers/${ze}/password`, { method: 'DELETE' })).status, 200);
  assert.equal((await z1.call('/api/admin/bookings?from=2026-10-12&to=2026-10-12')).status, 401);
  assert.equal((await login({ barberId: ze, password: 'nova-navalha-do-ze' })).status, 401);

  const a = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });
  await owner.call(`/api/admin/barbers/${ana}`, { method: 'PUT', body: { name: 'Ana', active: false } });
  assert.equal((await a.call('/api/admin/bookings?from=2026-10-12&to=2026-10-12')).status, 401);
  assert.equal((await login({ barberId: ana, password: 'tesoura-da-ana-2026' })).status, 401);
});

test('fotos: a dona muda a de qualquer cabeleireira, a cabeleireira só a sua; só JPEG e com tamanho limitado', async () => {
  const owner = await login({ password: 'palavra-passe-do-dona' });
  // A Ana foi desativada no teste anterior: volta a estar ativa com acesso
  await owner.call(`/api/admin/barbers/${ana}`, { method: 'PUT', body: { name: 'Ana', active: true } });
  await owner.call(`/api/admin/barbers/${ana}/password`, { method: 'PUT', body: { password: 'tesoura-da-ana-2026' } });
  const anaS = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);
  const image = `data:image/jpeg;base64,${jpeg.toString('base64')}`;

  assert.equal((await anaS.call(`/api/admin/barbers/${ana}/photo`, { method: 'PUT', body: { image: 'data:image/png;base64,AAAA' } })).status, 400);
  assert.equal((await anaS.call(`/api/admin/barbers/${ana}/photo`, { method: 'PUT', body: { image: `data:image/jpeg;base64,${Buffer.alloc(400, 1).toString('base64')}` } })).status, 400, 'não é JPEG');
  const big = `data:image/jpeg;base64,${Buffer.concat([jpeg, Buffer.alloc(210 * 1024)]).toString('base64')}`;
  assert.equal((await anaS.call(`/api/admin/barbers/${ana}/photo`, { method: 'PUT', body: { image: big } })).status, 400);
  assert.equal((await anaS.call(`/api/admin/barbers/${rui}/photo`, { method: 'PUT', body: { image } })).status, 403, 'a foto de outro não');

  const r = await anaS.call(`/api/admin/barbers/${ana}/photo`, { method: 'PUT', body: { image } });
  assert.equal(r.status, 200);
  const { barber } = await r.json();
  assert.ok(barber.photoUrl.startsWith(`/api/barbers/${ana}/photo?v=`), barber.photoUrl);
  // As clientes veem a foto (pelo endereço público, em cache)
  const pub = (await (await req('/api/barbers')).json()).barbers.find((b) => b.id === ana);
  assert.equal(pub.photoUrl, barber.photoUrl);
  const img = await req(barber.photoUrl);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), jpeg);

  assert.equal((await owner.call(`/api/admin/barbers/${rui}/photo`, { method: 'PUT', body: { image } })).status, 200, 'a dona muda a de qualquer um');
  assert.equal((await owner.call(`/api/admin/barbers/${ana}/photo`, { method: 'DELETE' })).status, 200);
  assert.equal((await req(`/api/barbers/${ana}/photo`)).status, 404);
});

test('a cabeleireira gere o seu perfil, folgas, horário e serviços; os dos outros não', async () => {
  const owner = await login({ password: 'palavra-passe-do-dona' });
  await owner.call(`/api/admin/barbers/${ana}`, { method: 'PUT', body: { name: 'Ana', active: true } });
  await owner.call(`/api/admin/barbers/${ana}/password`, { method: 'PUT', body: { password: 'tesoura-da-ana-2026' } });
  const a = await login({ barberId: ana, password: 'tesoura-da-ana-2026' });
  const corte = serviceId(db, 'Corte');

  const r = await a.call(`/api/admin/barbers/${ana}/profile`, { method: 'PUT', body: { name: 'Ana Sofia', specialty: 'Fades', daysOff: [1, 3], active: false, isOwner: true } });
  assert.equal(r.status, 200);
  const me = (await r.json()).barber;
  assert.deepEqual([me.name, me.specialty, me.daysOff, me.active, me.isOwner], ['Ana Sofia', 'Fades', [1, 3], true, false], 'muda o nome; ativo e dona não mudam');
  assert.equal((await a.call(`/api/admin/barbers/${ana}/profile`, { method: 'PUT', body: { name: 'A' } })).status, 400, 'nome demasiado curto');
  assert.equal((await a.call(`/api/admin/barbers/${ana}/hours`, { method: 'PUT', body: { days: [{ weekday: 5, open: '10:00', close: '14:00' }] } })).status, 200);
  assert.equal((await a.call(`/api/admin/barbers/${ana}/services`, { method: 'PUT', body: { services: [{ serviceId: corte, enabled: true, price: '13' }] } })).status, 200);

  for (const path of [`/api/admin/barbers/${rui}/profile`, `/api/admin/barbers/${rui}/hours`, `/api/admin/barbers/${rui}/services`]) {
    assert.equal((await a.call(path, { method: 'PUT', body: { name: 'Outro nome', specialty: 'x', days: [], services: [] } })).status, 403, path);
  }
  // O que ela mudou chega às clientes
  const pub = (await (await req(`/api/barbers?serviceId=${corte}`)).json()).barbers.find((b) => b.id === ana);
  assert.equal(pub.priceCents, 1300);
  assert.equal(pub.name, 'Ana Sofia');
  // A dona continua a poder mudar o dela
  assert.equal((await owner.call(`/api/admin/barbers/${ana}/hours`, { method: 'PUT', body: { days: [] } })).status, 200);
});
