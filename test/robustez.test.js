'use strict';
// Robustez: tenta partir a app, de propósito e por engano. Percorre TODAS as rotas (da cliente e da
// gestão) com entradas más (vazias, tipos errados, textos enormes, caracteres estranhos, ids que
// não existem) e exige que nunca haja erro do servidor (5xx), que as respostas da API sejam JSON e que
// quem não tem sessão nunca entre na gestão. Depois, cenários concretos de enganos e abusos.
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
const auth = require('../src/services/auth');
const adminRouter = require('../src/routes/admin');
const publicRouter = require('../src/routes/public');
const { testDb, at, serviceId } = require('./helpers');

let db, ana, openServers = [];

/** Base de dados nova para cada teste (os testes de abusos apagam e mudam coisas de propósito). */
async function fresh() {
  db = await testDb();
  const rui = (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id;
  await admin.updateBarber(db, rui, { name: 'Rui', isOwner: true });
  ana = (await admin.createBarber(db, { name: 'Ana' })).id;
  await auth.setBarberPassword(db, ana, 'tesoura-da-ana-2026');
  clock.setClock(at('2026-10-12', '10:00'));
}
test.after(() => { for (const s of openServers) s.close(); clock.resetClock(); });

/** Uma app nova (o limite geral de pedidos é por app) ligada à mesma base de dados. */
async function boot() {
  await db.run('DELETE FROM rate_limits'); // os limites guardados na BD também recomeçam
  const server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  openServers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, raw, headers = {}, session } = {}) => fetch(base + path, {
    method,
    headers: { Origin: base, ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {}), ...headers },
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  return { base, call, close: () => server.close() };
}

async function login(app, body) {
  const r = await app.call('/api/admin/login', { method: 'POST', body });
  const data = await r.json();
  assert.equal(r.status, 200, JSON.stringify(data));
  return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: data.csrfToken };
}

/** Rotas de um router do Express (método + caminho). */
const routesOf = (router) => router.stack.filter((l) => l.route && typeof l.route.path === 'string')
  .flatMap((l) => Object.keys(l.route.methods).map((m) => ({ method: m.toUpperCase(), path: l.route.path })));

const BODIES = [
  undefined, {}, [], 'texto', 123, null, { id: 'x', name: {}, ids: 'abc', date: '2026-13-45', time: '99:99' },
  { name: 'x'.repeat(4000), notes: 'y'.repeat(4000), email: 'z'.repeat(300) },
  { a: { b: { c: { d: [] } } }, ids: [null, 'a', {}], groups: 'x', names: [1, 2], password: {}, enabled: 'sim' },
  { name: '💇‍♀️ ñ <script>alert(1)</script> \u0000 "\' ; DROP TABLE services;--', price: '-5', durationMin: -1, serviceId: 'abc', barberId: [1], date: '2026-02-30', time: '25:00' },
  { serviceId: 1, date: '2026-10-16', time: '10:00', name: 'Teste', phone: '912345678', email: 'a@b.pt', consent: true, barberId: 'any', serviceIds: [1, 1, 1, 1, 1, 1, 1] },
];
const PARAMS = ['1', '0', '-1', '999999', 'abc', '%00', 'x'.repeat(300), '1;DROP%20TABLE%20services', 'p%3A912345678', '%E2%9C%93'];
const QUERIES = ['', '?q=%27%20OR%201%3D1--', '?q=%25_%5C', '?from=abc&to=xyz', '?limit=-1&offset=abc', '?limit=999999999&offset=-5', '?date=2026-02-30&serviceId=abc&barberId=%5B%5D',
  '?from=2026-01-01&to=2099-12-31', '?from=%22x%22%0d%0aX-Teste%3A%201&to=2026-10-31', '?serviceIds=1,1,1,1,1,1,1,abc&date=2026-10-16'];

/** Substitui :parâmetros do caminho por um valor. */
const fill = (path, value) => path.replace(/:[A-Za-z]+/g, value).replace(/\.ics$/, '.ics');

/** Faz os pedidos "maus" a uma rota e devolve os problemas encontrados. */
async function hammer(app, route, { prefix, session, extraBodies = [] }) {
  const problems = [];
  const hasParam = /:/.test(route.path);
  const paths = hasParam ? PARAMS.map((p) => fill(route.path, p)) : [route.path];
  const bodies = route.method === 'GET' || route.method === 'DELETE' ? [undefined] : [...BODIES, ...extraBodies];
  const queries = route.method === 'GET' ? QUERIES : [''];
  for (const p of paths) {
    for (const q of queries) {
      for (const body of bodies) {
        const url = `${prefix}${p}${q}`;
        let r;
        try {
          r = await app.call(url, { method: route.method, body, session });
        } catch (e) {
          problems.push(`${route.method} ${url} body=${JSON.stringify(body)?.slice(0, 60)} -> ${e.name}: ${e.message}`);
          continue;
        }
        const type = r.headers.get('content-type') || '';
        const text = await r.text();
        if (r.status >= 500) problems.push(`${route.method} ${url} body=${JSON.stringify(body)?.slice(0, 60)} -> ${r.status} ${text.slice(0, 120)}`);
        else if (prefix.startsWith('/api') && r.status >= 400 && !type.includes('json') && !type.includes('html')) problems.push(`${route.method} ${url} -> ${r.status} sem JSON (${type})`);
      }
    }
  }
  return problems;
}

test('a gestão: sem sessão, nenhuma rota deixa entrar nem rebenta', async () => {
  await fresh();
  const app = await boot();
  const bad = [];
  for (const route of routesOf(adminRouter)) {
    if (route.path === '/login' || route.path === '/login/2fa' || route.path === '/2fa/recovery' || route.path === '/optout') continue;
    const r = await app.call(`/api/admin${fill(route.path, '1')}`, { method: route.method, body: route.method === 'GET' || route.method === 'DELETE' ? undefined : {} });
    const text = await r.text();
    // "me" só diz se há sessão e "logout" sem sessão não faz nada: respondem 200 de propósito
    if (route.path === '/me' && r.status === 200 && /"(authenticated|loggedIn|logged)"s*:s*false|"role"s*:s*null/.test(text)) continue;
    if (route.path === '/logout' && r.status === 200) continue;
    if (![401, 403].includes(r.status)) bad.push(`${route.method} ${route.path} -> ${r.status} ${text.slice(0, 80)}`);
  }
  app.close();
  assert.deepEqual(bad, [], 'sem sessão tudo na gestão tem de dar 401/403');
});

test('a gestão: sem o código CSRF ou com origem errada, nada se altera', async () => {
  await fresh();
  const app = await boot();
  const s = await login(app, { password: 'palavra-da-dona-2026' });
  const r1 = await app.call('/api/admin/services', { method: 'POST', body: { name: 'Sem CSRF', durationMin: 30, price: '10' }, session: { cookie: s.cookie, csrf: 'errado' } });
  assert.ok([401, 403].includes(r1.status), `CSRF errado deu ${r1.status}`);
  const r2 = await app.call('/api/admin/services', { method: 'POST', body: { name: 'Origem má', durationMin: 30, price: '10' }, session: s, headers: { Origin: 'https://site-mau.example' } });
  assert.equal(r2.status, 403, 'origem de outro site é recusada');
  const list = await (await app.call('/api/admin/services', { session: s })).json();
  assert.ok(!list.services.some((x) => /CSRF|Origem má/.test(x.name)), 'nada foi criado');
  app.close();
});

test('a gestão, como dona: todas as rotas com entradas más nunca dão erro do servidor', async () => {
  await fresh();
  const problems = [];
  const routes = routesOf(adminRouter);
  // As que mexem na própria sessão ficam para o fim
  const last = (r) => /logout|\/password|2fa/.test(r.path);
  const ordered = [...routes.filter((r) => !last(r)), ...routes.filter(last)];
  for (const route of ordered) {
    const app = await boot();
    const s = await login(app, { password: 'palavra-da-dona-2026' });
    problems.push(...await hammer(app, route, { prefix: '/api/admin', session: s }));
    app.close();
  }
  assert.deepEqual(problems, [], `\n${problems.slice(0, 25).join('\n')}\n(${problems.length} problemas)`);
});

test('a gestão, como cabeleireira: todas as rotas com entradas más nunca dão erro do servidor', async () => {
  await fresh();
  const problems = [];
  const routes = routesOf(adminRouter).filter((r) => !/logout|\/password|2fa/.test(r.path));
  for (const route of routes) {
    const app = await boot();
    let s;
    try { s = await login(app, { barberId: ana, password: 'tesoura-da-ana-2026' }); } catch { app.close(); continue; }
    problems.push(...await hammer(app, route, { prefix: '/api/admin', session: s }));
    app.close();
  }
  assert.deepEqual(problems, [], `\n${problems.slice(0, 25).join('\n')}\n(${problems.length} problemas)`);
});

test('a cliente: todas as rotas públicas com entradas más nunca dão erro do servidor', async () => {
  await fresh();
  const problems = [];
  for (const route of routesOf(publicRouter)) {
    const app = await boot();
    problems.push(...await hammer(app, route, { prefix: '/api' }));
    app.close();
  }
  assert.deepEqual(problems, [], `\n${problems.slice(0, 25).join('\n')}\n(${problems.length} problemas)`);
});

test('pedidos mal feitos: JSON partido, tipo errado, corpo gigante e caminhos inventados', async () => {
  await fresh();
  const app = await boot();
  const expect = async (label, promise, ok) => {
    const r = await promise; const t = await r.text();
    assert.ok(ok.includes(r.status), `${label}: deu ${r.status} ${t.slice(0, 100)}`);
  };
  await expect('JSON partido', app.call('/api/bookings', { method: 'POST', raw: '{"name": ' }), [400]);
  await expect('JSON null', app.call('/api/bookings', { method: 'POST', raw: 'null' }), [400, 429]);
  await expect('corpo grande demais', app.call('/api/bookings', { method: 'POST', body: { notes: 'x'.repeat(60000) } }), [400, 413]);
  await expect('tipo de conteúdo errado', fetch(`${app.base}/api/bookings`, { method: 'POST', headers: { Origin: app.base, 'Content-Type': 'text/plain' }, body: 'olá' }), [400, 415]);
  await expect('API inexistente', app.call('/api/nao-existe'), [404]);
  await expect('API inexistente (POST)', app.call('/api/admin/nao-existe', { method: 'POST', body: {} }), [401, 403, 404]);
  await expect('página inexistente', fetch(`${app.base}/uma/pagina/qualquer`), [200, 404]);
  await expect('caminho com ..', fetch(`${app.base}/%2e%2e/%2e%2e/etc/passwd`), [200, 400, 403, 404]);
  await expect('método estranho', fetch(`${app.base}/api/config`, { method: 'TRACE' }).catch(() => ({ status: 405, text: async () => '' })), [400, 404, 405]);
  await expect('OPTIONS', fetch(`${app.base}/api/config`, { method: 'OPTIONS' }), [200, 204, 404]);
  await expect('query enorme', fetch(`${app.base}/api/availability/slots?serviceId=1&date=${'9'.repeat(7000)}`), [400, 414]);
  const cfg = await (await fetch(`${app.base}/api/config`)).json();
  assert.ok(cfg.shopName, 'a app continua a responder depois de tudo isto');
  app.close();
});

test('ninguém consegue marcar com dados estranhos: tudo é recusado com mensagem, nada é criado', async () => {
  await fresh();
  const app = await boot();
  const before = (await db.get('SELECT COUNT(*) AS n FROM bookings')).n;
  const base = { serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', name: 'Maria Silva', phone: '912345678', email: 'maria@example.com', consent: true };
  const bad = {
    'sem consentimento': { ...base, consent: false },
    'sem nome': { ...base, name: '' },
    'nome de 1 letra': { ...base, name: 'M' },
    'telemóvel curto': { ...base, phone: '123' },
    'telemóvel com letras': { ...base, phone: 'abcdefghi' },
    'email inválido': { ...base, email: 'isto-nao-e-email' },
    'data impossível': { ...base, date: '2026-02-30' },
    'data no passado': { ...base, date: '2020-01-01' },
    'data daqui a 10 anos': { ...base, date: '2036-10-16' },
    'hora impossível': { ...base, time: '25:99' },
    'hora de madrugada (fechado)': { ...base, time: '03:00' },
    'serviço inexistente': { ...base, serviceId: 99999 },
    'serviço como texto': { ...base, serviceId: '1; DROP TABLE services' },
    'cabeleireira inexistente': { ...base, barberId: 99999 },
    'honeypot preenchido': { ...base, website: 'http://spam.example' },
    'tudo vazio': {},
    'nome como objeto': { ...base, name: { x: 1 } },
    'serviços a mais': { ...base, serviceIds: [1, 2, 3, 4, 5, 6] },
  };
  const results = [];
  for (const [label, body] of Object.entries(bad)) {
    await db.run('DELETE FROM rate_limits');
    const r = await app.call('/api/bookings', { method: 'POST', body });
    const j = await r.json().catch(() => ({}));
    if (r.status < 400 || r.status >= 500 || !j.error) results.push(`${label}: ${r.status} ${JSON.stringify(j).slice(0, 80)}`);
  }
  assert.deepEqual(results, [], 'cada um destes tem de dar um erro 4xx com mensagem');
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM bookings')).n, before, 'nada foi criado');
  app.close();
});

test('texto malicioso nos campos: guarda-se como texto e nunca se executa nem parte a lista', async () => {
  await fresh();
  const app = await boot();
  const evil = '<img src=x onerror=alert(1)> <script>alert("xss")</script> ${7*7} {{7*7}} \' " ` \\ %s %n';
  await db.run('DELETE FROM rate_limits');
  const r = await app.call('/api/bookings', { method: 'POST', body: { serviceId: serviceId(db, 'Corte'), date: '2026-10-16', time: '10:00', name: evil.slice(0, 80), phone: '912345678', email: 'xss@example.com', consent: true } });
  assert.equal(r.status, 201, await r.clone().text());
  const s = await login(app, { password: 'palavra-da-dona-2026' });
  const list = await app.call('/api/admin/bookings?from=2026-10-01&to=2026-10-31', { session: s });
  assert.equal(list.status, 200);
  const clients = await app.call('/api/admin/clients?q=%3Cscript', { session: s });
  assert.equal(clients.status, 200);
  // Nunca se usa innerHTML com dados vindos do servidor (tudo entra com textContent)
  const fs = require('node:fs');
  const js = fs.readFileSync(require('node:path').join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const uses = (js.match(/\.innerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/g) || []);
  assert.deepEqual(uses, [], 'o front-end não pode usar innerHTML/eval');
  app.close();
});

test('exportar para Excel: nomes que parecem fórmulas não executam nada ao abrir o ficheiro', async () => {
  await fresh();
  const app = await boot();
  const s = await login(app, { password: 'palavra-da-dona-2026' });
  await db.run('DELETE FROM rate_limits');
  const created = await app.call('/api/admin/bookings', { method: 'POST', session: s, body: { barberId: (await db.get("SELECT id FROM barbers WHERE name = 'Rui'")).id, serviceId: serviceId(db, 'Corte'), date: '2026-10-15', time: '11:00', name: '=HYPERLINK("http://mau.example","clica")', phone: '913333333', notes: '+cmd|calc' } });
  assert.equal(created.status, 201, await created.clone().text());
  const csv = await (await app.call('/api/admin/reports/export.csv?from=2026-10-01&to=2026-10-31', { session: s })).text();
  const dangerous = csv.split('\n').flatMap((l) => l.split(/[;,]/)).map((c) => c.replace(/^"/, '')).filter((c) => /^[=+\-@]/.test(c) && !/^-?\d/.test(c) && !/^\+?\d/.test(c));
  assert.deepEqual(dangerous, [], `células perigosas no CSV: ${dangerous.join(' | ')}`);
  // Cabeçalho da transferência: um parâmetro com aspas ou quebras de linha não pode partir a resposta
  const r = await app.call('/api/admin/reports/export.csv?from=%22x%0d%0aSet-Cookie%3A%20a%3Db&to=2026-10-31', { session: s });
  assert.ok(r.status < 500, `export com datas más deu ${r.status}`);
  assert.ok(!r.headers.get('set-cookie'), 'sem injeção de cabeçalhos');
  app.close();
});
