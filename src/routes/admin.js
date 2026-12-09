'use strict';
const express = require('express');
const { config } = require('../config');
const clock = require('../lib/clock');
const time = require('../lib/time');
const session = require('../lib/session');
const { HttpError, toInt } = require('../lib/validate');
const availability = require('../services/availability');
const bookings = require('../services/bookings');
const admin = require('../services/admin');
const push = require('../notifiers/push');
const auth = require('../services/auth');
const twofactor = require('../services/twofactor');
const reviews = require('../services/reviews');
const clientEmails = require('../jobs/clientEmails');
const clients = require('../services/clients');
const anamneseSvc = require('../services/anamnese');
const consent = require('../services/consent');
const visitPhotos = require('../services/visitPhotos');
const stock = require('../services/stock');
const contactsImport = require('../services/contactsImport');
const reports = require('../services/reports');
const extras = require('../services/extras');
const loyalty = require('../services/loyalty');
const vouchers = require('../services/vouchers');
const checkout = require('../services/checkout');

/** Emails à cliente sem atrasar a resposta (em funções do Netlify espera-se, no máx. 4 s). */
async function inBackground(tasks) {
  const all = Promise.allSettled(tasks);
  if (config.serverless) await Promise.race([all, new Promise((r) => setTimeout(r, 4000))]);
}
const { buildReviewEmail } = require('../jobs/reviewEmail');

const router = express.Router();

/* ---------- Autenticação ---------- */

router.post('/login', async (req, res) => {
  const db = req.app.locals.db;
  // Cabeleireira (não dona): entra com a palavra-passe dele e só vê o que é dele
  const who = toInt((req.body || {}).barberId);
  const chosen = who ? await db.get('SELECT * FROM barbers WHERE id = ? AND deleted = 0', who) : null;
  if (chosen && !chosen.is_owner) {
    const pw = req.body && req.body.password;
    if (typeof pw !== 'string' || !pw || pw.length > 200) throw new HttpError(400, 'Indique a palavra-passe.');
    const b = await auth.verifyBarberPassword(db, chosen.id, pw);
    if (!b) {
      console.warn(`[login] Palavra-passe errada (cabeleireira #${chosen.id}) a partir de ${req.ip}`);
      throw new HttpError(401, chosen.password_hash && chosen.active ? 'Palavra-passe incorreta.' : `${chosen.name} ainda não tem acesso. Peça à dona para definir a sua palavra-passe.`);
    }
    return res.json(await startSession(req, res, { barberId: b.id }));
  }
  const ownerAs = chosen && chosen.is_owner ? chosen.id : null;
  if (!(await auth.getAdminHash(db))) throw new HttpError(503, 'O login está desativado: falta configurar ADMIN_PASSWORD_HASH no .env.');
  const password = req.body && req.body.password;
  if (typeof password !== 'string' || !password || password.length > 200) throw new HttpError(400, 'Indique a palavra-passe.');
  const ok = await auth.verifyPassword(db, password);
  if (!ok) {
    console.warn(`[login] Palavra-passe errada a partir de ${req.ip}`);
    throw new HttpError(401, 'Palavra-passe incorreta.');
  }
  // 2FA ativa e dispositivo não lembrado: falta o código da app autenticadora
  if ((await twofactor.isEnabled(db)) && !(await twofactor.isTrusted(db, req.cookies[session.TRUST_COOKIE]))) {
    const p = twofactor.makePendingToken();
    res.cookie(session.PENDING_2FA_COOKIE, p.value, session.cookieOptions(p.expires));
    return res.json({ authenticated: false, twoFactorRequired: true });
  }
  res.json(await startSession(req, res, { ownerAs }));
});

/** Cria a sessão (dona: depois da palavra-passe e, se ativa, da 2FA; cabeleireira: depois da palavra-passe dele). */
async function startSession(req, res, { barberId = null, ownerAs = null } = {}) {
  const db = req.app.locals.db;
  await session.destroySession(db, req.cookies[session.COOKIE]);
  const s = await session.createSession(db, { barberId, ownerAs });
  res.cookie(session.COOKIE, s.token, session.cookieOptions(s.expires));
  console.log(`[login] ${barberId ? `Cabeleireira #${barberId}` : 'Dona'} autenticado a partir de ${req.ip}`);
  return { authenticated: true, csrfToken: s.csrf, ...(await whoIs(db, barberId, ownerAs)) };
}

/** Papel da sessão para a interface: dona (vê tudo) ou cabeleireira (só o que é dele). Pode haver várias donas. */
async function whoIs(db, barberId, ownerAs = null) {
  if (barberId == null) {
    const owner = await db.get('SELECT id, name FROM barbers WHERE is_owner = 1 AND deleted = 0 ORDER BY (id = ?) DESC, sort_order, id', ownerAs);
    return { role: 'owner', barberId: owner ? owner.id : null, name: owner ? owner.name : 'Dona' };
  }
  const b = await db.get('SELECT id, name FROM barbers WHERE id = ?', barberId);
  return { role: 'barber', barberId, name: b ? b.name : 'Cabeleireira' };
}

function clearCookie(res, name) {
  const { expires, ...opts } = session.cookieOptions(); // mesmos atributos, senão o browser não apaga cookies __Host-
  res.clearCookie(name, opts);
}

// Segundo passo do login: código de 6 dígitos ou código de recuperação
router.post('/login/2fa', async (req, res) => {
  const db = req.app.locals.db;
  if (!twofactor.checkPendingToken(req.cookies[session.PENDING_2FA_COOKIE])) {
    throw new HttpError(401, 'O tempo para introduzir o código acabou. Entre de novo com a palavra-passe.', { code: '2FA_EXPIRED' });
  }
  const kind = await twofactor.verifyCode(db, req.body && req.body.code);
  if (!kind) {
    console.warn(`[login] Código 2FA errado a partir de ${req.ip}`);
    throw new HttpError(401, 'Código incorreto.');
  }
  clearCookie(res, session.PENDING_2FA_COOKIE);
  if ((req.body || {}).remember === true) {
    const t = await twofactor.makeTrustToken(db);
    res.cookie(session.TRUST_COOKIE, t.value, session.cookieOptions(t.expires));
  }
  // A dona escolhida no primeiro passo ("Quem é?")
  const who = toInt((req.body || {}).barberId);
  const owner = who ? await db.get('SELECT id FROM barbers WHERE id = ? AND is_owner = 1 AND deleted = 0', who) : null;
  const s = await startSession(req, res, { ownerAs: owner ? owner.id : null });
  res.json({ ...s, usedRecovery: kind === 'recovery', recoveryLeft: (await twofactor.status(db)).recoveryLeft });
});

router.post('/logout', async (req, res) => {
  await session.destroySession(req.app.locals.db, req.cookies[session.COOKIE]);
  clearCookie(res, session.COOKIE);
  res.json({ authenticated: false });
});

router.get('/me', async (req, res) => {
  const s = await session.getSession(req.app.locals.db, req.cookies[session.COOKIE]);
  res.set('Cache-Control', 'no-store');
  if (s && s.barberId != null && !(await auth.getBarberAccount(req.app.locals.db, s.barberId))) {
    await session.destroySession(req.app.locals.db, req.cookies[session.COOKIE]);
    return res.json({ authenticated: false });
  }
  res.json(s ? { authenticated: true, csrfToken: s.csrf, ...(await whoIs(req.app.locals.db, s.barberId, s.ownerAs)) } : { authenticated: false });
});

/* ---------- Middleware: sessão + token CSRF ---------- */

router.use(async (req, res, next) => {
  const s = await session.getSession(req.app.locals.db, req.cookies[session.COOKIE]);
  if (!s) throw new HttpError(401, 'A sua sessão expirou. Entre novamente.', { code: 'AUTH' });
  // Cabeleireira desativada, removido ou sem acesso: a sessão deixa de valer
  if (s.barberId != null && !(await auth.getBarberAccount(req.app.locals.db, s.barberId))) {
    await session.destroySession(req.app.locals.db, req.cookies[session.COOKIE]);
    throw new HttpError(401, 'O seu acesso à gestão terminou. Fale com a dona.', { code: 'AUTH' });
  }
  req.staff = { owner: s.barberId == null, barberId: s.barberId };
  await reviews.applyToConfig(req.app.locals.db); // link do Google atual (mensagens de WhatsApp)
  if (!['GET', 'HEAD'].includes(req.method) && !session.safeEqual(req.get('x-csrf-token'), s.csrf)) {
    throw new HttpError(403, 'Pedido recusado (token de segurança inválido). Recarregue a página.');
  }
  res.set('Cache-Control', 'no-store');
  next();
});

/** Só a dona pode fazer isto (serviços, equipa, horário, regras, segurança). */
function ownerOnly(req) {
  if (!req.staff.owner) throw new HttpError(403, 'Só a dona do salão pode fazer isto.');
}

/** Cabeleireira: a marcação tem de ser dele (senão faz de conta que não existe). */
async function ownBooking(req, id) {
  if (req.staff.owner) return;
  const row = await req.app.locals.db.get('SELECT barber_id FROM bookings WHERE id = ?', id);
  if (!row || row.barber_id !== req.staff.barberId) throw new HttpError(404, 'Marcação não encontrada.');
}

/** Lista de marcações (já apresentadas): a cabeleireira só vê as dele. */
const mine = (req, list) => (req.staff.owner ? list : list.filter((b) => b.barberId === req.staff.barberId));

function idParam(req) {
  const id = toInt(req.params.id);
  if (!id || id < 1) throw new HttpError(400, 'Identificador inválido.');
  return id;
}

/* ---------- Agenda / marcações ---------- */

router.get('/bookings', async (req, res) => {
  const { from, to } = req.query;
  if (!time.isValidDate(from) || !time.isValidDate(to) || to < from || time.diffDays(from, to) > 62) {
    throw new HttpError(400, 'Intervalo de datas inválido.');
  }
  const list = mine(req, await bookings.listBookings(req.app.locals.db, from, to));
  const withCounts = await bookings.withNoShowCounts(req.app.locals.db, list, clock.now());
  res.json({ bookings: await loyalty.withLoyalty(req.app.locals.db, withCounts, clock.now()) });
});

router.post('/bookings', async (req, res) => {
  const db = req.app.locals.db;
  const input = bookings.validateManualInput(req.body);
  if (!req.staff.owner) input.barberId = req.staff.barberId; // a cabeleireira só marca na agenda dele
  if (input.repeat) {
    const series = await bookings.createSeries(db, input, { now: clock.now(), ip: req.ip });
    console.log(`[marcação] série ${series.seriesId}: ${series.created.length} marcações, ${series.skipped.length} saltadas`);
    await inBackground(series.created.filter((r) => r.end_at > clock.now().toISOString()).slice(0, 1).map((r) => clientEmails.sendConfirmation(db, r)));
    return res.status(201).json({ booking: bookings.present(series.created[0], { admin: true }), created: series.created.length, skipped: series.skipped });
  }
  const row = await bookings.createBooking(db, input, { source: 'manual', now: clock.now(), ip: req.ip });
  console.log(`[marcação] #${row.id} manual: ${row.service_name} com ${row.barber_name} em ${row.start_at}${row.forced_overlap ? ' (forçada)' : ''}`);
  if (row.end_at > clock.now().toISOString()) await inBackground([clientEmails.sendConfirmation(db, row)]);
  res.status(201).json({ booking: bookings.present(row, { admin: true }) });
});

router.put('/bookings/:id', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  const input = bookings.validateManualInput(req.body);
  if (!req.staff.owner) input.barberId = req.staff.barberId;
  const before = await req.app.locals.db.get('SELECT start_at FROM bookings WHERE id = ?', id);
  const row = await bookings.updateBooking(req.app.locals.db, id, input, { now: clock.now() });
  // Mudou o dia/hora: a cliente recebe a marcação alterada por email (se deixou email)
  if (before && before.start_at !== row.start_at && row.end_at > clock.now().toISOString()) await inBackground([clientEmails.sendConfirmation(req.app.locals.db, row, { changed: true })]);
  console.log(`[marcação] #${id} alterada na gestão: ${row.service_name} em ${row.start_at}${row.forced_overlap ? ' (forçada)' : ''}`);
  res.json({ booking: bookings.present(row, { admin: true }) });
});

router.delete('/bookings/:id', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  const db = req.app.locals.db;
  const ids = req.query.serie === 'seguintes' ? await bookings.cancelSeriesFrom(db, id, clock.now())
    : ((await bookings.cancelBooking(db, id, clock.now())) ? [id] : []);
  if (!ids.length) throw new HttpError(404, 'Marcação não encontrada ou já cancelada.');
  const rows = await Promise.all(ids.map((x) => db.get('SELECT * FROM bookings WHERE id = ?', x)));
  await inBackground([...rows.slice(0, 1).map((r) => clientEmails.sendCancelled(db, r))]);
  console.log(`[marcação] #${id} cancelada na gestão`);
  res.json({ ok: true, cancelled: ids.length });
});

/* ---------- Aceitar ou recusar pedidos online ---------- */

router.get('/approvals', async (req, res) => {
  const db = req.app.locals.db;
  res.json({ enabled: await bookings.requiresApproval(db), pending: mine(req, await bookings.listPendingApprovals(db)), stale: mine(req, await bookings.listStaleApprovals(db)) });
});
router.put('/settings/require-approval', async (req, res) => {
  ownerOnly(req);
  res.json({ enabled: await bookings.setRequiresApproval(req.app.locals.db, (req.body || {}).enabled) });
});
router.post('/bookings/:id/accept', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  const booking = await bookings.acceptBooking(req.app.locals.db, id, { now: clock.now(), force: (req.body || {}).force === true });
  await inBackground([clientEmails.sendConfirmation(req.app.locals.db, await req.app.locals.db.get('SELECT * FROM bookings WHERE id = ?', id))]);
  console.log(`[marcação] #${id} aceite na gestão`);
  res.json({ booking });
});
// Propor outra hora num pedido: horas livres a sério, e a proposta (com email à cliente)
router.get('/bookings/:id/free-slots', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  res.json({ date: req.query.date, slots: await bookings.freeSlotsForProposal(req.app.locals.db, id, req.query.date, clock.now()) });
});
router.post('/bookings/:id/propose', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  const db = req.app.locals.db;
  const row = await bookings.proposeTime(db, id, req.body || {}, { now: clock.now() });
  await inBackground([clientEmails.sendProposal(db, row)]);
  console.log(`[marcação] #${id} nova hora proposta à cliente: ${row.proposed_start_at}`);
  res.json({ booking: bookings.present(row, { admin: true }) });
});
router.post('/bookings/:id/decline', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  const booking = await bookings.declineBooking(req.app.locals.db, id, clock.now());
  const declined = await req.app.locals.db.get('SELECT * FROM bookings WHERE id = ?', id);
  // Se a hora do pedido já passou, só se arquiva: avisar a cliente dias depois não faz sentido
  if (declined.end_at > clock.now().toISOString()) await inBackground([clientEmails.sendCancelled(req.app.locals.db, declined)]);
  console.log(`[marcação] #${id} recusada na gestão`);
  res.json({ booking });
});

/* ---------- Faltas ---------- */

router.post('/bookings/:id/no-show', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  const booking = await bookings.setNoShow(req.app.locals.db, id, (req.body || {}).noShow, clock.now());
  const [withCount] = await bookings.withNoShowCounts(req.app.locals.db, [booking], clock.now());
  res.json({ booking: withCount });
});

/* ---------- Caixa ---------- */

router.post('/bookings/:id/payment', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  res.json({ booking: await checkout.pay(req.app.locals.db, id, req.body, clock.now()) });
});
router.delete('/bookings/:id/payment', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  res.json({ booking: await checkout.unpay(req.app.locals.db, id) });
});

// "Ficou a dever": a marcação não fica paga, mas a cliente fica marcada. Pagar mais tarde tira a marca.
router.post('/bookings/:id/owe', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  res.json({ booking: await checkout.owe(req.app.locals.db, id, req.body) });
});
router.delete('/bookings/:id/owe', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  res.json({ booking: await checkout.clearOwed(req.app.locals.db, id) });
});

/* ---------- Clientes ---------- */

// Cabeleireira: só as clientes que tiveram (ou têm) marcação com ele, e só o histórico com ele
const clientScope = (req) => (req.staff.owner ? null : req.staff.barberId);
async function clientAccess(req, key) {
  if (!req.staff.owner && !(await clients.clientHasBarber(req.app.locals.db, key, req.staff.barberId))) throw new HttpError(404, 'Cliente não encontrado.');
}
router.get('/clients', async (req, res) => {
  const db = req.app.locals.db;
  const scope = { q: req.query.q || '', barberId: clientScope(req) };
  // Por páginas: ?limit=20&offset=40 (por defeito, as primeiras 20)
  const limit = Math.min(Math.max(toInt(req.query.limit) || 20, 1), 50);
  const offset = Math.max(toInt(req.query.offset) || 0, 0);
  res.json({ clients: await clients.listClients(db, { ...scope, now: clock.now(), limit, offset }), total: await clients.countClients(db, scope), limit, offset });
});
// Importar fichas do Google Contactos (ficheiro "Google CSV"): só a dona
router.post('/clients/import', async (req, res) => {
  ownerOnly(req);
  const r = await contactsImport.importContacts(req.app.locals.db, (req.body || {}).csv, clock.now());
  console.log(`[clientes] importação: ${JSON.stringify(r)}`);
  res.json(r);
});
// Quem deve dinheiro (a cabeleireira só vê as dívidas das suas marcações)
router.get('/clients-debts', async (req, res) => {
  res.json(await clients.listDebtors(req.app.locals.db, { barberId: clientScope(req) }));
});
router.get('/clients/:key', async (req, res) => {
  await clientAccess(req, req.params.key);
  const client = await clients.getClient(req.app.locals.db, req.params.key, { barberId: clientScope(req), now: clock.now() });
  const db = req.app.locals.db;
  res.json({ client: { ...client, loyalty: await loyalty.loyaltyForKey(db, req.params.key, clock.now()), anamnese: await anamneseSvc.latestForKey(db, req.params.key),
    consent: await consent.currentForKey(db, req.params.key),
    // Link pessoal da ficha de anamnese: o que a cliente preencher fica sempre nesta ficha
    fichaUrl: `${config.baseUrl}/ficha/${await anamneseSvc.linkTokenFor(db, req.params.key, clock.now())}` } });
});
router.put('/clients/:key/notes', async (req, res) => {
  await clientAccess(req, req.params.key);
  const b = req.body || {};
  res.json(await clients.setClientNotes(req.app.locals.db, req.params.key, { notes: b.notes, formula: b.formula, allergies: b.allergies }, clock.now()));
});
// Consentimento RGPD: o texto a mostrar no tablet, assinar, retirar e ver a assinatura
router.get('/consent-form', (req, res) => { res.json(consent.form()); });
router.post('/clients/:key/consent', async (req, res) => {
  await clientAccess(req, req.params.key);
  res.status(201).json({ consent: await consent.sign(req.app.locals.db, req.params.key, req.body, clock.now()) });
});
router.delete('/clients/:key/consent', async (req, res) => {
  await clientAccess(req, req.params.key);
  res.json({ consent: await consent.revoke(req.app.locals.db, req.params.key, clock.now()) });
});
router.get('/consents/:id/signature', async (req, res) => {
  const sig = await consent.signatureOf(req.app.locals.db, idParam(req));
  if (!sig) throw new HttpError(404, 'Assinatura não encontrada.');
  await clientAccess(req, sig.clientKey);
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' });
  res.send(sig.bytes);
});
// Nota de uma visita (aparece no histórico da cliente)
router.put('/bookings/:id/visit-note', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  res.json(await clients.setVisitNote(req.app.locals.db, id, (req.body || {}).notes));
});

/* ---------- Fotos das visitas (evolução da cliente) ---------- */

router.get('/bookings/:id/photos', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  res.json({ photos: await visitPhotos.listForBooking(req.app.locals.db, id) });
});
router.post('/bookings/:id/photos', async (req, res) => {
  const id = idParam(req);
  await ownBooking(req, id);
  res.status(201).json({ photos: await visitPhotos.addPhoto(req.app.locals.db, id, (req.body || {}).image, clock.now()) });
});
router.get('/photos/:id', async (req, res) => {
  const photo = await visitPhotos.getPhoto(req.app.locals.db, idParam(req));
  if (!photo) throw new HttpError(404, 'Foto não encontrada.');
  await ownBooking(req, photo.bookingId);
  // Fotos de clientes: só nesta sessão e neste aparelho, nunca em caches partilhadas
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
  res.send(photo.bytes);
});
router.delete('/photos/:id', async (req, res) => {
  const id = idParam(req);
  const bookingId = await visitPhotos.bookingOf(req.app.locals.db, id);
  if (!bookingId) throw new HttpError(404, 'Foto não encontrada.');
  await ownBooking(req, bookingId);
  res.json(await visitPhotos.removePhoto(req.app.locals.db, id));
});

/* ---------- Stock de produtos (extra do plano) ---------- */

function stockOn() {
  if (!config.planStock) throw new HttpError(403, 'O stock de produtos não está incluído no plano.');
}
router.get('/stock', async (req, res) => {
  stockOn();
  res.json(await stock.listProducts(req.app.locals.db));
});
router.post('/stock/products', async (req, res) => {
  stockOn(); ownerOnly(req);
  res.status(201).json({ product: await stock.createProduct(req.app.locals.db, req.body, { barberId: req.staff.barberId, now: clock.now() }) });
});
router.put('/stock/products/:id', async (req, res) => {
  stockOn(); ownerOnly(req);
  res.json({ product: await stock.updateProduct(req.app.locals.db, idParam(req), req.body) });
});
router.delete('/stock/products/:id', async (req, res) => {
  stockOn(); ownerOnly(req);
  res.json(await stock.deleteProduct(req.app.locals.db, idParam(req)));
});
// Qualquer pessoa da equipa regista o que usou ou o que chegou
router.post('/stock/products/:id/moves', async (req, res) => {
  stockOn();
  const db = req.app.locals.db;
  const r = await stock.addMove(db, idParam(req), req.body, { barberId: req.staff.barberId, now: clock.now() });
  if (r.becameLow) await inBackground([push.notifyLowStock(db, r.product)]);
  res.status(201).json({ product: r.product });
});
router.get('/stock/products/:id/moves', async (req, res) => {
  stockOn();
  res.json({ moves: await stock.listMoves(req.app.locals.db, idParam(req)) });
});
// Produtos usados numa visita (ficha da cliente): desconta do stock e fica ligado à marcação
router.post('/bookings/:id/products', async (req, res) => {
  stockOn();
  const db = req.app.locals.db;
  const id = idParam(req);
  await ownBooking(req, id);
  const b = await db.get('SELECT status FROM bookings WHERE id = ?', id);
  if (!b) throw new HttpError(404, 'Marcação não encontrada.');
  if (b.status === 'cancelled') throw new HttpError(400, 'Esta marcação foi cancelada.');
  const r = await stock.useInBooking(db, id, req.body || {}, { barberId: req.staff.barberId, now: clock.now() });
  if (r.becameLow) await inBackground([push.notifyLowStock(db, r.product)]);
  res.status(201).json({ product: r.product, products: (await stock.usedForBookings(db, [id]))[id] || [] });
});
// Desfaz um uso numa visita: devolve a quantidade ao stock (movimento de entrada com a mesma nota)
router.delete('/bookings/:id/products/:moveId', async (req, res) => {
  stockOn();
  const db = req.app.locals.db;
  const id = idParam(req);
  await ownBooking(req, id);
  const m = await db.get("SELECT id, product_id, delta FROM stock_moves WHERE id = ? AND booking_id = ? AND kind = 'uso'", idParam({ params: { id: req.params.moveId } }), id);
  if (!m) throw new HttpError(404, 'Produto não encontrado nesta visita.');
  await stock.addMove(db, m.product_id, { kind: 'entrada', quantity: -m.delta, note: 'Desfeito: uso numa visita' }, { barberId: req.staff.barberId, now: clock.now() });
  await db.run('UPDATE stock_moves SET booking_id = NULL WHERE id = ?', m.id);
  res.json({ products: (await stock.usedForBookings(db, [id]))[id] || [] });
});

/* ---------- Relatórios ---------- */

// Cabeleireira: só o dele; dona: todos ou uma cabeleireira (?barberId=)
const reportScope = (req) => (req.staff.owner ? (toInt(req.query.barberId) || null) : req.staff.barberId);
router.get('/reports', async (req, res) => {
  res.json({ report: await reports.report(req.app.locals.db, { from: req.query.from, to: req.query.to, barberId: reportScope(req), now: clock.now() }) });
});
router.get('/reports/export.csv', async (req, res) => {
  const csv = await reports.exportCsv(req.app.locals.db, { from: req.query.from, to: req.query.to, barberId: reportScope(req), now: clock.now() });
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="marcacoes-${req.query.from}-a-${req.query.to}.csv"` });
  res.send(csv);
});

/* ---------- Página, fidelização e vales (definições da dona) ---------- */

router.get('/extras', async (req, res) => {
  ownerOnly(req);
  const db = req.app.locals.db;
  res.json({ settings: await extras.getExtras(db), gallery: await extras.listGallery(db), options: { loyaltyEvery: extras.LOYALTY_EVERY, voucherMonths: extras.VOUCHER_MONTHS } });
});
router.put('/extras', async (req, res) => {
  ownerOnly(req);
  res.json({ settings: await extras.updateExtras(req.app.locals.db, req.body) });
});
/** A galeria só existe no plano com extras (é da página de apresentação). */
function galleryInPlan() {
  if (!config.planExtras) throw new HttpError(403, 'A galeria não está incluída no plano.');
}
router.post('/gallery', async (req, res) => {
  ownerOnly(req);
  galleryInPlan();
  res.status(201).json({ gallery: await extras.addGalleryPhoto(req.app.locals.db, (req.body || {}).image, clock.now()) });
});
router.delete('/gallery/:id', async (req, res) => {
  ownerOnly(req);
  res.json({ gallery: await extras.removeGalleryPhoto(req.app.locals.db, idParam(req)) });
});

/* ---------- Vales de oferta (dona e cabeleireiras podem criar e consultar) ---------- */

async function vouchersOn(req) {
  if (!(await extras.getExtras(req.app.locals.db)).vouchers) throw new HttpError(400, 'Os vales de oferta estão desligados nas Definições.');
}
router.get('/vouchers', async (req, res) => {
  res.json({ vouchers: await vouchers.listVouchers(req.app.locals.db, clock.now()) });
});
router.get('/vouchers/:code', async (req, res) => {
  const v = await vouchers.getVoucher(req.app.locals.db, req.params.code, clock.now());
  if (!v) throw new HttpError(404, 'Vale não encontrado. Verifique o código.');
  res.json({ voucher: v });
});
router.post('/vouchers', async (req, res) => {
  await vouchersOn(req);
  const v = await vouchers.createVoucher(req.app.locals.db, req.body, clock.now());
  console.log(`[vales] Criado ${v.code} (${v.valueLabel})`);
  res.status(201).json({ voucher: v });
});
router.post('/vouchers/:id/void', async (req, res) => {
  ownerOnly(req);
  res.json({ voucher: await vouchers.voidVoucher(req.app.locals.db, idParam(req), clock.now()) });
});

/* ---------- WhatsApp automático: quantas mensagens este mês ---------- */

router.get('/whatsapp-status', async (req, res) => {
  const waProvider = require('../notifiers/waProvider');
  const configured = waProvider.isConfigured();
  res.json({ configured, provider: waProvider.provider(), ...(configured ? await waProvider.usage(req.app.locals.db, { now: clock.now() }) : {}) });
});

/* ---------- Confirmações, lembretes e faltas (definições da dona) ---------- */

router.get('/messages', async (req, res) => {
  ownerOnly(req);
  res.json({ settings: await clientEmails.getMessageSettings(req.app.locals.db), emailConfigured: require('../notifiers/email').isConfigured(),
    options: { reminderHours: clientEmails.REMINDER_HOURS, clientChangeHours: clientEmails.CHANGE_HOURS, noShowLimit: clientEmails.NO_SHOW_LIMITS } });
});
router.put('/messages', async (req, res) => {
  ownerOnly(req);
  res.json({ settings: await clientEmails.updateMessageSettings(req.app.locals.db, req.body) });
});

/* ---------- Pedidos de avaliação por WhatsApp ---------- */

router.get('/review-requests', async (req, res) => {
  const db = req.app.locals.db;
  const enabled = await admin.getWhatsappReviews(db);
  res.json({
    enabled,
    configured: Boolean(config.googleReviewUrl),
    pending: enabled ? mine(req, await bookings.listPendingReviewRequests(db, clock.now())) : [],
  });
});
// Avaliações no Google: link, email automático e WhatsApp (só a dona)
router.get('/reviews', async (req, res) => {
  ownerOnly(req);
  const db = req.app.locals.db;
  const s = await reviews.getReviewSettings(db);
  const sample = buildReviewEmail({ name: 'João Silva', shopName: config.shopName, reviewUrl: s.url || '(link do Google)', optoutUrl: `${config.baseUrl}/optout?token=…`, signer: config.ownerName });
  res.json({ settings: s, delays: reviews.DELAYS, status: await reviews.reviewStatus(db, clock.now()),
    preview: { emailSubject: sample.subject, emailText: sample.text,
      whatsappText: `Olá João! Obrigado pela visita. Se gostou do resultado, deixe-nos uma avaliação no Google, ajuda-nos muito: ${s.url || '(link do Google)'}\n\n${config.shopName}` } });
});
router.put('/reviews', async (req, res) => {
  ownerOnly(req);
  res.json({ settings: await reviews.updateReviewSettings(req.app.locals.db, req.body) });
});
router.put('/settings/whatsapp-reviews', async (req, res) => {
  ownerOnly(req);
  res.json({ enabled: await admin.setWhatsappReviews(req.app.locals.db, (req.body || {}).enabled) });
});
router.post('/bookings/:id/review-request', async (req, res) => {
  await ownBooking(req, idParam(req));
  const kind = (req.body || {}).kind;
  res.json({ booking: await bookings.setReviewRequest(req.app.locals.db, idParam(req), kind === 'dismissed' ? 'dismissed' : 'whatsapp', clock.now()) });
});
router.delete('/bookings/:id/review-request', async (req, res) => {
  await ownBooking(req, idParam(req));
  res.json({ booking: await bookings.setReviewRequest(req.app.locals.db, idParam(req), null, clock.now()) });
});

/* ---------- Serviços ---------- */

router.get('/services', async (req, res) => {
  res.json({ services: await admin.listServices(req.app.locals.db, { includeInactive: true }) });
});
router.post('/services', async (req, res) => {
  ownerOnly(req);
  res.status(201).json({ service: await admin.createService(req.app.locals.db, req.body) });
});
// Tem de vir antes de /services/:id
router.put('/services/order', async (req, res) => {
  ownerOnly(req);
  res.json({ services: await admin.reorderServices(req.app.locals.db, (req.body || {}).ids) });
});
// Grupos de serviços (também antes de /services/:id)
router.put('/services/groups/order', async (req, res) => {
  ownerOnly(req);
  res.json(await admin.reorderServiceGroups(req.app.locals.db, (req.body || {}).groups));
});
router.post('/services/groups/delete', async (req, res) => {
  ownerOnly(req);
  res.json(await admin.deleteServiceGroup(req.app.locals.db, (req.body || {}).name));
});
router.delete('/services/:id', async (req, res) => {
  ownerOnly(req);
  res.json(await admin.deleteService(req.app.locals.db, idParam(req)));
});
router.put('/services/:id', async (req, res) => {
  ownerOnly(req);
  res.json({ service: await admin.updateService(req.app.locals.db, idParam(req), req.body) });
});

/* ---------- Cabeleireiras ---------- */

router.get('/barbers', async (req, res) => {
  const db = req.app.locals.db;
  const [list, details] = await Promise.all([admin.listBarbers(db, { includeInactive: true }), admin.barberDetails(db)]);
  res.json({ barbers: list.map((b) => ({ ...b, hours: details.hours[b.id] || [], services: details.services[b.id] || [] })) });
});
router.post('/barbers', async (req, res) => {
  ownerOnly(req);
  res.status(201).json({ barber: await admin.createBarber(req.app.locals.db, req.body) });
});
// Tem de vir antes de /barbers/:id
router.put('/barbers/order', async (req, res) => {
  ownerOnly(req);
  res.json({ barbers: await admin.reorderBarbers(req.app.locals.db, (req.body || {}).ids) });
});
// Palavra-passe de uma cabeleireira (definir/repor) e tirar o acesso: só a dona
router.put('/barbers/:id/password', async (req, res) => {
  ownerOnly(req);
  const id = idParam(req);
  const b = await req.app.locals.db.get('SELECT is_owner FROM barbers WHERE id = ? AND deleted = 0', id);
  if (!b) throw new HttpError(404, 'Cabeleireira não encontrada.');
  if (b.is_owner) throw new HttpError(400, 'Quem tem acesso total entra com a palavra-passe da gestão (Conta e segurança).');
  await auth.setBarberPassword(req.app.locals.db, id, (req.body || {}).password);
  console.log(`[segurança] Palavra-passe da cabeleireira #${id} definida pela dona`);
  res.json({ ok: true });
});
/** A dona mexe em qualquer cabeleireira; cada cabeleireira só no seu perfil, horário, serviços e foto. */
function ownOrOwner(req, id, what = 'o seu próprio perfil') {
  if (!req.staff.owner && id !== req.staff.barberId) throw new HttpError(403, `Só pode mudar ${what}.`);
}

// Perfil (nome, especialidade e folgas), horário próprio e serviços de cada cabeleireira
router.put('/barbers/:id/profile', async (req, res) => {
  const id = idParam(req);
  ownOrOwner(req, id);
  res.json({ barber: await admin.updateBarberProfile(req.app.locals.db, id, req.body) });
});
router.put('/barbers/:id/hours', async (req, res) => {
  ownOrOwner(req, idParam(req));
  res.json({ hours: await admin.updateBarberHours(req.app.locals.db, idParam(req), (req.body || {}).days) });
});
router.put('/barbers/:id/services', async (req, res) => {
  ownOrOwner(req, idParam(req));
  res.json({ services: await admin.updateBarberServices(req.app.locals.db, idParam(req), (req.body || {}).services) });
});

// Foto: a dona muda a de qualquer cabeleireira; cada cabeleireira pode mudar a sua
const ownPhoto = (req, id) => ownOrOwner(req, id, 'a sua própria foto');
router.put('/barbers/:id/photo', async (req, res) => {
  const id = idParam(req);
  ownPhoto(req, id);
  res.json({ barber: await admin.setBarberPhoto(req.app.locals.db, id, (req.body || {}).image, clock.now()) });
});
router.delete('/barbers/:id/photo', async (req, res) => {
  const id = idParam(req);
  ownPhoto(req, id);
  await admin.removeBarberPhoto(req.app.locals.db, id);
  res.json({ ok: true });
});
router.delete('/barbers/:id/password', async (req, res) => {
  ownerOnly(req);
  await auth.clearBarberPassword(req.app.locals.db, idParam(req));
  res.json({ ok: true });
});
router.put('/barbers/:id', async (req, res) => {
  ownerOnly(req);
  res.json({ barber: await admin.updateBarber(req.app.locals.db, idParam(req), req.body) });
});
router.delete('/barbers/:id', async (req, res) => {
  ownerOnly(req);
  res.json(await admin.deleteBarber(req.app.locals.db, idParam(req), clock.now()));
});

/* ---------- Horário semanal ---------- */

router.get('/working-hours', async (req, res) => {
  res.json({ days: await admin.listWorkingHours(req.app.locals.db) });
});
router.put('/working-hours', async (req, res) => {
  ownerOnly(req);
  res.json({ days: await admin.updateWorkingHours(req.app.locals.db, req.body && req.body.days) });
});

/* ---------- Bloqueios ---------- */

router.get('/blocks', async (req, res) => {
  const fromIso = time.startOfLocalDay(time.todayLocal(clock.now())).toISOString();
  const blocks = await admin.listBlocks(req.app.locals.db, { fromIso });
  // Cabeleireira: os do salão toda e os dele
  res.json({ blocks: req.staff.owner ? blocks : blocks.filter((b) => b.barberId == null || b.barberId === req.staff.barberId) });
});
router.post('/blocks', async (req, res) => {
  const body = req.staff.owner ? req.body : { ...(req.body || {}), barberId: req.staff.barberId };
  res.status(201).json(await admin.createBlock(req.app.locals.db, body));
});
router.delete('/blocks/:id', async (req, res) => {
  if (!req.staff.owner) {
    const blk = await req.app.locals.db.get('SELECT barber_id FROM time_blocks WHERE id = ?', idParam(req));
    if (!blk || blk.barber_id !== req.staff.barberId) throw new HttpError(404, 'Bloqueio não encontrado.');
  }
  if (!(await admin.deleteBlock(req.app.locals.db, idParam(req)))) throw new HttpError(404, 'Bloqueio não encontrado.');
  res.json({ ok: true });
});

/* ---------- Conta: palavra-passe e sessões ---------- */

router.put('/password', async (req, res) => {
  const body = req.body || {};
  if (!req.staff.owner) {
    await auth.changeBarberPassword(req.app.locals.db, req.staff.barberId, { current: body.current, next: body.next }, { keepToken: req.cookies[session.COOKIE] });
    return res.json({ ok: true });
  }
  await auth.changePassword(req.app.locals.db, { current: body.current, next: body.next }, { keepToken: req.cookies[session.COOKIE] });
  console.log(`[segurança] Palavra-passe da gestão alterada a partir de ${req.ip}; outras sessões terminadas.`);
  res.json({ ok: true });
});

router.post('/sessions/logout-others', async (req, res) => {
  const n = await session.destroyAllSessions(req.app.locals.db, { except: req.cookies[session.COOKIE], scope: req.staff.owner ? 'owner' : req.staff.barberId });
  if (req.staff.owner) await twofactor.bumpTrustEpoch(req.app.locals.db); // dispositivos lembrados voltam a pedir o código
  console.log(`[segurança] ${n} outra(s) sessão(ões) terminada(s) na gestão`);
  res.json({ ok: true, ended: n });
});

/* ---------- Verificação em dois passos ---------- */

router.get('/2fa', async (req, res) => {
  ownerOnly(req);
  res.json(await twofactor.status(req.app.locals.db));
});
router.post('/2fa/setup', async (req, res) => {
  ownerOnly(req);
  res.json(await twofactor.startSetup(req.app.locals.db));
});
router.post('/2fa/enable', async (req, res) => {
  ownerOnly(req);
  const codes = await twofactor.confirmSetup(req.app.locals.db, req.body && req.body.code);
  console.log(`[segurança] Verificação em dois passos ATIVADA a partir de ${req.ip}`);
  res.json({ ok: true, recoveryCodes: codes });
});
router.post('/2fa/disable', async (req, res) => {
  ownerOnly(req);
  const db = req.app.locals.db;
  const body = req.body || {};
  if (!(await auth.verifyPassword(db, body.password))) throw new HttpError(400, 'Palavra-passe incorreta.', { fields: { password: 'Incorreta.' } });
  if (!(await twofactor.verifyCode(db, body.code))) throw new HttpError(400, 'Código incorreto.', { fields: { code: 'Incorreto.' } });
  await twofactor.disable(db);
  console.log(`[segurança] Verificação em dois passos DESATIVADA a partir de ${req.ip}`);
  res.json({ ok: true });
});
router.post('/2fa/recovery', async (req, res) => {
  ownerOnly(req);
  res.json({ recoveryCodes: await twofactor.regenerateRecovery(req.app.locals.db, req.body && req.body.code) });
});

/* ---------- Notificações da app (Web Push) ---------- */

router.get('/push', async (req, res) => {
  res.json({
    enabled: push.isConfigured(),
    publicKey: config.vapidPublicKey || null,
    devices: await push.countSubscriptions(req.app.locals.db, { barberId: req.staff.barberId }),
  });
});
router.post('/push/subscribe', async (req, res) => {
  if (!push.isConfigured()) throw new HttpError(503, 'As notificações da app ainda não estão configuradas no servidor (faltam as chaves VAPID).');
  const devices = await push.saveSubscription(req.app.locals.db, req.body, { barberId: req.staff.barberId });
  console.log(`[Push] Dispositivo registado (${devices} no total)`);
  res.status(201).json({ ok: true, devices });
});
router.post('/push/unsubscribe', async (req, res) => {
  await push.removeSubscription(req.app.locals.db, req.body && req.body.endpoint);
  res.json({ ok: true, devices: await push.countSubscriptions(req.app.locals.db, { barberId: req.staff.barberId }) });
});
router.post('/push/test', async (req, res) => {
  const r = await push.sendToAll(req.app.locals.db, {
    title: config.shopName, body: 'As notificações estão a funcionar. Vai receber um aviso a cada marcação online.',
    url: config.adminPath, tag: 'teste',
  }, { kind: 'test', audience: { scope: req.staff.barberId } });
  if (r.status === 'none') throw new HttpError(400, 'Nenhum dispositivo registado. Ative primeiro as notificações.');
  res.json(r);
});

/* ---------- Definições e registo de notificações ---------- */

router.get('/settings', async (req, res) => {
  res.json({ settings: await availability.getSettings(req.app.locals.db) });
});
router.put('/settings', async (req, res) => {
  ownerOnly(req);
  res.json({ settings: await admin.updateSettings(req.app.locals.db, req.body) });
});

// Registo de notificações, por páginas (?page=1, 10 por página, mais recentes primeiro)
const NOTIF_PAGE_SIZE = 10;
router.get('/notifications', async (req, res) => {
  ownerOnly(req);
  const db = req.app.locals.db;
  const total = (await db.get('SELECT COUNT(*) AS n FROM notification_log')).n;
  const pages = Math.max(1, Math.ceil(total / NOTIF_PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, toInt(req.query.page) || 1));
  const rows = await db.all('SELECT * FROM notification_log ORDER BY id DESC LIMIT ? OFFSET ?', NOTIF_PAGE_SIZE, (page - 1) * NOTIF_PAGE_SIZE);
  res.json({
    page, pages, total,
    notifications: rows.map((r) => ({ ...r, createdLabel: `${time.formatDate(time.toLocalParts(r.created_at).date)} ${time.toLocalParts(r.created_at).time}` })),
  });
});

module.exports = router;
