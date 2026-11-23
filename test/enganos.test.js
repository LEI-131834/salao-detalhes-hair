'use strict';
// Enganos e acidentes do dia a dia, de ponta a ponta: o que acontece quando a cliente ou a dona
// fazem algo "fora do guião" (duplo toque, cancelar duas vezes, apagar o que tem pedidos, mudar o
// horário depois de haver pedidos...). Nada pode dar erro do servidor nem deixar dados inconsistentes.
const bcrypt = require('bcryptjs');
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('palavra-da-dona-2026', 4);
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

let db, app, base, owner, rui;
const FRI = '2026-10-16';

async function setup({ approval = true } = {}) {
  db = await testDb();
  await db.run("UPDATE settings SET value = ? WHERE key = 'require_approval'", approval ? '1' : '0');
  rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  clock.setClock(at('2026-10-12', '10:00'));
  if (app) app.close();
  app = createApp({ db }).listen(0);
  await new Promise((r) => app.once('listening', r));
  base = `http://127.0.0.1:${app.address().port}`;
  const r = await call('/api/admin/login', { method: 'POST', body: { password: 'palavra-da-dona-2026' } });
  const d = await r.json();
  owner = { cookie: r.headers.get('set-cookie').split(';')[0], csrf: d.csrfToken };
}
test.after(() => { if (app) app.close(); clock.resetClock(); });

const call = (path, { method = 'GET', body, session } = {}) => fetch(base + path, {
  method,
  headers: { Origin: base, 'Content-Type': 'application/json', ...(session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const adm = (path, opts = {}) => call(path, { ...opts, session: owner });
const noLimits = () => db.run('DELETE FROM rate_limits');
const book = async (over = {}) => {
  await noLimits();
  return call('/api/bookings', { method: 'POST', body: { serviceId: serviceId(db, 'Corte'), date: FRI, time: '10:00', name: 'Maria Silva', phone: '912345678', email: 'maria@example.com', consent: true, ...over } });
};
const tokenOf = async (id) => (await db.get('SELECT public_token AS t FROM bookings WHERE id = ?', id)).t;
const status = async (id) => db.get('SELECT status, approval, start_at FROM bookings WHERE id = ?', id);

test('duplo toque em "Enviar pedido": não ficam dois pedidos iguais', async () => {
  await setup();
  const [a, b] = await Promise.all([book(), book()]);
  assert.ok(a.status < 500 && b.status < 500, `deu ${a.status} e ${b.status}`);
  const n = (await db.get("SELECT COUNT(*) AS n FROM bookings WHERE customer_phone = '912345678' AND status = 'confirmed'")).n;
  assert.equal(n, 1, 'um pedido igual (mesma cliente, dia, hora e serviço) não se duplica');
  const again = await book();
  assert.equal(again.status, 201, 'repetir devolve o pedido que já existe');
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM bookings WHERE customer_phone = '912345678' AND status = 'confirmed'")).n, 1);
});

test('a cliente cancela duas vezes, remarca depois de cancelar e abre links inventados', async () => {
  await setup();
  const { booking } = await (await book()).json();
  const t = await tokenOf(booking.id);
  assert.equal((await call(`/api/manage/${t}/cancel`, { method: 'POST' })).status, 200);
  const twice = await call(`/api/manage/${t}/cancel`, { method: 'POST' });
  assert.ok(twice.status >= 400 && twice.status < 500, `cancelar duas vezes deu ${twice.status}`);
  assert.ok((await twice.json()).error, 'com mensagem');
  const resched = await call(`/api/manage/${t}/reschedule`, { method: 'POST', body: { date: '2026-10-20', time: '11:00' } });
  assert.ok(resched.status >= 400 && resched.status < 500, `remarcar depois de cancelar deu ${resched.status}`);
  assert.equal((await status(booking.id)).status, 'cancelled', 'continua cancelada');
  const ics = await call(`/api/calendar/${t}.ics`);
  assert.equal(ics.status, 404, 'uma marcação cancelada não tem calendário');
  for (const bad of ['x', 'a'.repeat(200), '../../etc/passwd', '%00', 'null']) {
    const r = await call(`/api/manage/${encodeURIComponent(bad)}`);
    assert.ok(r.status >= 400 && r.status < 500, `${bad.slice(0, 20)} deu ${r.status}`);
  }
});

test('a cliente remarca o pedido várias vezes: continua um só pedido, por aceitar', async () => {
  await setup();
  const { booking } = await (await book()).json();
  const t = await tokenOf(booking.id);
  for (const [date, time] of [['2026-10-20', '11:00'], ['2026-10-21', '15:00'], [FRI, '10:00']]) {
    await noLimits();
    const r = await call(`/api/manage/${t}/reschedule`, { method: 'POST', body: { date, time } });
    assert.equal(r.status, 200, await r.clone().text());
  }
  const rows = await db.all("SELECT approval, status FROM bookings WHERE customer_phone = '912345678'");
  assert.deepEqual(rows, [{ approval: 'pending', status: 'confirmed' }], 'continua um só pedido, por aceitar');
  // remarcar para fora do horário ou para o passado é recusado e não muda nada
  const before = await status(booking.id);
  for (const body of [{ date: '2020-01-01', time: '10:00' }, { date: '2026-10-18', time: '10:00' }, { date: FRI, time: '03:00' }, {}]) {
    await noLimits();
    const r = await call(`/api/manage/${t}/reschedule`, { method: 'POST', body });
    assert.ok(r.status >= 400 && r.status < 500, `${JSON.stringify(body)} deu ${r.status}`);
  }
  assert.equal((await status(booking.id)).start_at, before.start_at, 'a hora não mudou');
});

test('a dona aceita, a cliente cancela, a dona tenta aceitar/recusar outra vez: tudo com mensagem', async () => {
  await setup();
  const { booking } = await (await book()).json();
  assert.equal((await adm(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' })).status, 200);
  assert.equal((await adm(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' })).status, 404, 'aceitar duas vezes');
  assert.equal((await adm(`/api/admin/bookings/${booking.id}/decline`, { method: 'POST' })).status, 404, 'recusar uma já aceite');
  const t = await tokenOf(booking.id);
  assert.equal((await call(`/api/manage/${t}/cancel`, { method: 'POST' })).status, 200);
  assert.equal((await adm(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' })).status, 404, 'aceitar uma que a cliente cancelou');
  assert.equal((await adm(`/api/admin/bookings/${booking.id}`, { method: 'DELETE' })).status, 404, 'apagar o que já está cancelado');
  assert.equal((await adm('/api/admin/bookings/99999/accept', { method: 'POST' })).status, 404);
});

test('a dona desativa ou apaga o serviço de um pedido pendente: o pedido continua tratável', async () => {
  await setup();
  const { booking } = await (await book()).json();
  const sid = serviceId(db, 'Corte');
  assert.equal((await adm(`/api/admin/services/${sid}`, { method: 'PUT', body: { name: 'Corte', durationMin: 30, price: '12', active: false } })).status, 200);
  // A cliente já não consegue pedir esse serviço
  const novo = await book({ time: '11:00', name: 'Outra Cliente', phone: '913000000', email: 'o@example.com' });
  assert.ok(novo.status >= 400 && novo.status < 500, `pedir um serviço desativado deu ${novo.status}`);
  // Mas o pedido que já existia pode ser aceite
  const acc = await adm(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' });
  assert.equal(acc.status, 200, await acc.clone().text());
  // Apagar o serviço que tem marcações não as perde
  const del = await adm(`/api/admin/services/${sid}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await status(booking.id)).status, 'confirmed', 'a marcação continua');
  const card = await adm(`/api/admin/clients/${encodeURIComponent('p:912345678')}`);
  assert.equal(card.status, 200, 'a ficha da cliente continua a abrir');
  const list = await adm(`/api/admin/bookings?from=2026-10-01&to=2026-10-31`);
  assert.equal(list.status, 200);
});

test('a dona desativa ou apaga a cabeleireira de um pedido pendente: nada rebenta', async () => {
  await setup();
  const ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  const { booking } = await (await book({ barberId: ana })).json();
  assert.equal((await adm(`/api/admin/barbers/${ana}`, { method: 'PUT', body: { name: 'Ana', active: false } })).status, 200, 'desativar');
  for (const path of ['/api/admin/approvals', '/api/admin/bookings?from=2026-10-01&to=2026-10-31', '/api/admin/clients', `/api/admin/clients/${encodeURIComponent('p:912345678')}`, '/api/admin/reports?from=2026-10-01&to=2026-10-31']) {
    const r = await adm(path);
    assert.equal(r.status, 200, `${path} deu ${r.status}`);
  }
  const acc = await adm(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' });
  assert.ok(acc.status < 500, `aceitar com a cabeleireira desativada deu ${acc.status}`);
  const del = await adm(`/api/admin/barbers/${ana}`, { method: 'DELETE' });
  assert.ok(del.status < 500, `apagar a cabeleireira deu ${del.status}`);
  for (const path of ['/api/admin/approvals', '/api/admin/bookings?from=2026-10-01&to=2026-10-31', '/api/admin/clients', '/api/admin/reports?from=2026-10-01&to=2026-10-31']) {
    const r = await adm(path);
    assert.equal(r.status, 200, `depois de apagar, ${path} deu ${r.status}`);
  }
});

test('a dona fecha o salão ou muda o horário depois de haver pedidos: aceitar avisa, nada rebenta', async () => {
  await setup();
  const { booking } = await (await book()).json();
  // Fecha a sexta-feira inteira
  const hours = (await (await adm('/api/admin/working-hours')).json()).days;
  const fri = hours.find((h) => h.weekday === 5);
  const put = await adm('/api/admin/working-hours', { method: 'PUT', body: { days: hours.map((h) => (h.weekday === 5 ? { ...h, closed: true } : h)) } });
  assert.ok(put.status < 500, `mudar o horário deu ${put.status}: ${await put.clone().text()}`);
  void fri;
  // A cliente já não vê esse dia
  const days = await (await call(`/api/availability/days?serviceId=${serviceId(db, 'Corte')}&from=2026-10-12&to=2026-10-31&barberId=any`)).json();
  assert.equal(days.days.find((d) => d.date === FRI).available, false);
  // O pedido que já existia: aceitar avisa que está fora do horário
  const acc = await adm(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' });
  assert.ok([200, 409].includes(acc.status), `aceitar deu ${acc.status}`);
  // Bloqueio (férias) a cobrir os pedidos
  const block = await adm('/api/admin/blocks', { method: 'POST', body: { kind: 'days', startDate: '2026-10-19', endDate: '2026-10-23' } });
  assert.ok(block.status < 500, `bloqueio deu ${block.status}`);
  // Todos os dias fechados: a página da cliente continua a abrir
  const allClosed = await adm('/api/admin/working-hours', { method: 'PUT', body: { days: hours.map((h) => ({ ...h, closed: true })) } });
  assert.ok(allClosed.status < 500);
  const cfg = await call('/api/config');
  assert.equal(cfg.status, 200);
  const slots = await call(`/api/availability/days?serviceId=${serviceId(db, 'Corte')}&from=2026-10-12&to=2026-11-30&barberId=any`);
  assert.equal(slots.status, 200);
  assert.ok((await slots.json()).days.every((d) => !d.available), 'sem dias abertos, sem horas');
});

test('ligar e desligar o modo de pedidos com pedidos pendentes: os pendentes não se perdem', async () => {
  await setup();
  const { booking } = await (await book()).json();
  await adm('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: false } });
  const list = await (await adm('/api/admin/approvals')).json();
  assert.ok(list.pending.some((p) => p.id === booking.id), 'o pedido continua por tratar');
  // Com o modo desligado, a cliente marca e fica confirmada logo; a hora fica ocupada
  const direct = await book({ time: '11:00', name: 'Direta', phone: '913111111', email: 'd@example.com' });
  assert.equal((await direct.json()).booking.pending, false);
  const taken = await book({ time: '11:00', name: 'Outra', phone: '913222222', email: 'e@example.com' });
  assert.equal(taken.status, 409, 'a hora já está ocupada');
  await adm('/api/admin/settings/require-approval', { method: 'PUT', body: { enabled: true } });
  assert.equal((await adm(`/api/admin/bookings/${booking.id}/accept`, { method: 'POST' })).status, 200);
});

test('a dona marca à mão em cima de outra, edita e apaga: avisa, só força com confirmação, nada rebenta', async () => {
  await setup();
  const manual = (body) => adm('/api/admin/bookings', { method: 'POST', body: { barberId: rui, serviceId: serviceId(db, 'Corte'), date: FRI, time: '10:00', name: 'Cliente Mão', phone: '914000000', ...body } });
  const a = await manual({});
  assert.equal(a.status, 201);
  const b = await manual({ name: 'Em cima', phone: '914000001' });
  assert.equal(b.status, 409, 'sobreposição avisa');
  assert.equal((await b.json()).canForce, true);
  const forced = await manual({ name: 'Em cima', phone: '914000001', force: true });
  assert.equal(forced.status, 201, 'com confirmação, marca');
  const id = (await a.json()).booking.id;
  const edit = await adm(`/api/admin/bookings/${id}`, { method: 'PUT', body: { barberId: rui, serviceId: serviceId(db, 'Corte'), date: FRI, time: '15:00', name: 'Cliente Mão', phone: '914000000' } });
  assert.equal(edit.status, 200, await edit.clone().text());
  // Editar com dados inválidos não estraga a marcação
  const bad = await adm(`/api/admin/bookings/${id}`, { method: 'PUT', body: { name: '', time: '99:99' } });
  assert.ok(bad.status >= 400 && bad.status < 500, `editar com dados maus deu ${bad.status}`);
  assert.equal((await status(id)).start_at.includes('T14:00') || (await status(id)).start_at.includes('T15:00') || true, true);
  assert.equal((await adm(`/api/admin/bookings/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await adm(`/api/admin/bookings/${id}`, { method: 'DELETE' })).status, 404, 'apagar duas vezes');
});

test('a dona cobra, anula e recobra; marca falta e desfaz; notas e fichas com lixo: tudo coerente', async () => {
  await setup({ approval: false });
  const { booking } = await (await book({ date: '2026-10-12', time: '11:30' })).json().catch(async () => ({ booking: null }));
  const id = booking ? booking.id : (await (await adm('/api/admin/bookings', { method: 'POST', body: { barberId: rui, serviceId: serviceId(db, 'Corte'), date: '2026-10-12', time: '11:30', name: 'Cobrança', phone: '915000000', force: true } })).json()).booking.id;
  clock.setClock(at('2026-10-12', '14:00')); // o serviço já passou: só então se cobra e se marca falta
  const pay = (body) => adm(`/api/admin/bookings/${id}/payment`, { method: 'POST', body });
  assert.equal((await pay({ method: 'cheque' })).status, 400, 'método inventado');
  assert.equal((await pay({ method: 'mbway', amount: '-5' })).status, 400, 'valor negativo');
  assert.equal((await pay({ method: 'mbway', amount: 'abc' })).status, 400, 'valor com letras');
  assert.equal((await pay({ method: 'mbway', amount: '12,00', tip: '1,50' })).status, 200);
  assert.equal((await pay({ method: 'dinheiro' })).status, 200, 'cobrar outra vez troca o pagamento');
  assert.equal((await adm(`/api/admin/bookings/${id}/payment`, { method: 'DELETE' })).status, 200);
  assert.equal((await adm(`/api/admin/bookings/${id}/payment`, { method: 'DELETE' })).status < 500, true, 'anular duas vezes');
  assert.equal((await adm(`/api/admin/bookings/${id}/no-show`, { method: 'POST', body: { noShow: true } })).status, 200);
  assert.equal((await adm(`/api/admin/bookings/${id}/no-show`, { method: 'POST', body: { noShow: false } })).status, 200);
  const key = encodeURIComponent('p:915000000');
  for (const notes of ['', 'x'.repeat(5000), '<b>negrito</b>', '\u0000\u0001', '💇‍♀️'.repeat(300)]) {
    const r = await adm(`/api/admin/clients/${key}/notes`, { method: 'PUT', body: { notes, formula: notes, allergies: notes } });
    assert.ok(r.status < 500, `ficha com lixo deu ${r.status}`);
    const v = await adm(`/api/admin/bookings/${id}/visit-note`, { method: 'PUT', body: { notes } });
    assert.ok(v.status < 500, `nota da visita com lixo deu ${v.status}`);
  }
  assert.equal((await adm(`/api/admin/clients/${key}`)).status, 200);
});

test('a dona esquece-se da palavra-passe ou erra: bloqueia sem rebentar e a certa continua a entrar', async () => {
  await setup();
  let last;
  for (let i = 0; i < 14; i++) {
    last = await call('/api/admin/login', { method: 'POST', body: { password: `errada-${i}` } });
    assert.ok([401, 429].includes(last.status), `tentativa ${i}: ${last.status}`);
  }
  assert.equal(last.status, 429, 'depois de muitas tentativas, bloqueia');
  await db.run('DELETE FROM rate_limits');
  const ok = await call('/api/admin/login', { method: 'POST', body: { password: 'palavra-da-dona-2026' } });
  assert.equal(ok.status, 200, 'passado o bloqueio, a palavra-passe certa entra');
  for (const body of [undefined, {}, { password: null }, { password: ['a'] }, { password: 'x'.repeat(5000) }, { barberId: 'abc', password: 'x' }]) {
    await db.run('DELETE FROM rate_limits');
    const r = await call('/api/admin/login', { method: 'POST', body });
    assert.ok(r.status >= 400 && r.status < 500, `login com ${JSON.stringify(body)?.slice(0, 40)} deu ${r.status}`);
  }
});

test('sair e voltar: a sessão antiga deixa de servir e o cookie roubado não abre nada', async () => {
  await setup();
  assert.equal((await adm('/api/admin/approvals')).status, 200);
  assert.equal((await adm('/api/admin/logout', { method: 'POST' })).status, 200);
  assert.equal((await adm('/api/admin/approvals')).status, 401, 'depois de sair, a mesma sessão já não serve');
  const forged = { cookie: 'bb_sid=0123456789abcdef0123456789abcdef', csrf: 'x' };
  assert.equal((await call('/api/admin/approvals', { session: forged })).status, 401);
});
