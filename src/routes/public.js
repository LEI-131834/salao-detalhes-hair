'use strict';
// API pública: nunca devolve dados de outras clientes, apenas serviços, cabeleireiras e horas livres.
const express = require('express');
const { config } = require('../config');
const clock = require('../lib/clock');
const time = require('../lib/time');
const { HttpError, toInt } = require('../lib/validate');
const availability = require('../services/availability');
const bookings = require('../services/bookings');
const admin = require('../services/admin');
const whatsapp = require('../notifiers/whatsapp');
const push = require('../notifiers/push');
const calendar = require('../services/calendar');
const clientEmails = require('../jobs/clientEmails');
const extras = require('../services/extras');
const waProvider = require('../notifiers/waProvider');
const loyalty = require('../services/loyalty');
const anamnese = require('../services/anamnese');
const anamneseDef = require('../lib/anamnese');

/** Envios que não podem atrasar nem fazer falhar a resposta. Em funções (Netlify) espera-se por eles (máx. 4 s). */
async function inBackground(tasks) {
  const all = Promise.allSettled(tasks);
  if (config.serverless) await Promise.race([all, new Promise((r) => setTimeout(r, 4000))]);
}

const router = express.Router();

async function getActiveService(db, id) {
  const sid = toInt(id);
  const s = sid && await db.get('SELECT * FROM services WHERE id = ? AND active = 1', sid);
  if (!s) throw new HttpError(404, 'Serviço não encontrado.');
  return s;
}

/** ?serviceIds=1,5 (vários na mesma marcação) ou ?serviceId=1. Devolve o serviço ou a lista. */
async function servicesParam(db, q) {
  if (q.serviceIds) {
    const ids = [...new Set(String(q.serviceIds).split(',').map((x) => toInt(x)))].slice(0, 4);
    const rows = [];
    for (const id of ids) rows.push(await getActiveService(db, id));
    return rows.length === 1 ? rows[0] : rows;
  }
  return getActiveService(db, q.serviceId);
}

/** ?barberId=… opcional: vazio ou "any" = sem preferência. Cabeleireira inexistente/inativo -> 404. */
async function barberParam(db, raw) {
  if (raw === undefined || raw === '' || raw === 'any') return null;
  const id = toInt(raw);
  if (!id || !(await availability.getBarber(db, id))) throw new HttpError(404, 'Cabeleireira não encontrada.');
  return id;
}

router.get('/config', async (req, res) => {
  const settings = await availability.getSettings(req.app.locals.db);
  const now = clock.now();
  res.json({
    shopName: config.shopName,
    tagline: config.shopTagline,
    // Cabeçalho do talão da marcação
    address: config.shopAddress || null,
    contact: config.shopContact || null,
    instagram: config.instagram || null,
    today: time.todayLocal(now),
    maxDate: time.addDays(time.todayLocal(now), settings.maxAdvanceDays),
    minNoticeMinutes: settings.minNoticeMinutes,
    maxAdvanceDays: settings.maxAdvanceDays,
    requireApproval: await bookings.requiresApproval(req.app.locals.db),
    // O que está ligado (Definições → Página, fidelização e vales)
    features: await (async () => { const x = await extras.getExtras(req.app.locals.db); return { plan: x.plan, landing: x.landing, multiService: x.multiService, chooseBarber: x.chooseBarber && !x.sharedTeam, sharedTeam: x.sharedTeam, showPrices: x.showPrices, fichaFirstBooking: x.fichaFirstBooking, stock: x.stock, autoWhatsapp: waProvider.isConfigured(), whatsappKeepsApp: waProvider.keepsApp(), email: require('../notifiers/email').isConfigured(), loyalty: x.loyalty, loyaltyEvery: x.loyaltyEvery, vouchers: x.vouchers }; })(),
  });
});

/** Página de apresentação: sobre nós, galeria, equipa, preços, horário, morada e contactos. */
router.get('/home', async (req, res) => {
  const db = req.app.locals.db;
  const x = await extras.getExtras(db);
  const [gallery, barbers, services, hours] = await Promise.all([extras.listGallery(db), admin.listBarbers(db), admin.listServices(db), admin.listWorkingHours(db)]);
  const address = config.shopAddress || '';
  res.json({
    enabled: x.landing, about: x.about, gallery, services,
    barbers: barbers.map(({ hasAccess, commissionPct, ...b }) => b),
    hours: hours.map((h) => ({ weekday: h.weekday, label: h.label, closed: h.closed, open: h.open, close: h.close, breakStart: h.breakStart, breakEnd: h.breakEnd })),
    address, contact: config.shopContact || '', instagram: config.instagram || '',
    maps: address ? { link: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`, embed: `https://www.google.com/maps?q=${encodeURIComponent(address)}&output=embed`, waze: `https://waze.com/ul?q=${encodeURIComponent(address)}` } : null,
    loyalty: x.loyalty ? { every: x.loyaltyEvery } : null, vouchers: x.vouchers,
  });
});

router.get('/gallery/:id/photo', async (req, res) => {
  const photo = await extras.getGalleryPhoto(req.app.locals.db, toInt(req.params.id));
  if (!photo) throw new HttpError(404, 'Foto não encontrada.');
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.send(photo);
});

router.get('/services', async (req, res) => {
  res.json({ services: await admin.listServices(req.app.locals.db) });
});

router.get('/barbers', async (req, res) => {
  // Para as clientes e para o "Quem é?" do login: sem dados de acesso. Com ?serviceId, só quem faz
  // esse serviço, com o preço e a duração de cada cabeleireira.
  const db = req.app.locals.db;
  const list = req.query.serviceIds ? await admin.barbersForService(db, String(req.query.serviceIds).split(',').map((x) => toInt(x)).slice(0, 4))
    : req.query.serviceId ? await admin.barbersForService(db, toInt(req.query.serviceId)) : await admin.listBarbers(db);
  res.json({ barbers: list.map(({ hasAccess, ...b }) => b) });
});

// Foto de uma cabeleireira (o endereço leva a versão, por isso pode ficar em cache muito tempo)
router.get('/barbers/:id/photo', async (req, res) => {
  const id = toInt(req.params.id);
  const photo = id && await admin.getBarberPhoto(req.app.locals.db, id);
  if (!photo) throw new HttpError(404, 'Sem foto.');
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.send(photo);
});

router.get('/availability/days', async (req, res) => {
  const db = req.app.locals.db;
  const service = await servicesParam(db, req.query);
  const { from, to } = req.query;
  if (!time.isValidDate(from) || !time.isValidDate(to) || to < from || time.diffDays(from, to) > 62) {
    throw new HttpError(400, 'Intervalo de datas inválido.');
  }
  const barberId = await barberParam(db, req.query.barberId);
  // Modo de pedidos: as clientes veem só o horário do salão, nunca as marcações já feitas
  const ignoreBookings = await bookings.requiresApproval(db);
  const days = await availability.getDaysAvailability(db, { from, to, service, now: clock.now(), barberId, ignoreBookings });
  res.json({ days });
});

router.get('/availability/slots', async (req, res) => {
  const db = req.app.locals.db;
  const service = await servicesParam(db, req.query);
  if (!time.isValidDate(req.query.date)) throw new HttpError(400, 'Data inválida.');
  const barberId = await barberParam(db, req.query.barberId);
  const slots = await availability.getSlotsForDay(db, { date: req.query.date, service, now: clock.now(), barberId, ignoreBookings: await bookings.requiresApproval(db) });
  res.json({ date: req.query.date, slots: slots.map((s) => s.time) });
});

router.post('/bookings', async (req, res) => {
  const db = req.app.locals.db;
  const body = req.body || {};
  // Honeypot: campo invisível que só os bots preenchem.
  if (typeof body.website === 'string' && body.website.trim() !== '') {
    console.warn(`[anti-spam] Honeypot preenchido a partir de ${req.ip}`);
    throw new HttpError(400, 'Não foi possível concluir a marcação.');
  }
  const input = bookings.validatePublicInput(body);
  // Primeira marcação: antes de a pedir, a cliente preenche a ficha de anamnese (o pedido volta a ser enviado a seguir)
  if ((await extras.getExtras(db)).fichaFirstBooking && await anamnese.needed(db, { phone: input.phone, email: input.email })) {
    throw new HttpError(422, 'Na primeira marcação precisamos que preencha uma ficha rápida sobre o seu cabelo.', { code: 'FICHA_REQUIRED', needsFicha: true });
  }
  // Sem escolha de cabeleireira: o salão atribui sempre, mesmo que o pedido traga uma
  if (!(await extras.getExtras(db)).chooseBarber) input.barberId = null;
  const row = await bookings.createBooking(db, input, { source: 'online', now: clock.now(), ip: req.ip });
  if (row.duplicate) {
    // Pedido repetido (duplo toque): devolve o mesmo resultado, sem criar nada nem avisar outra vez
    console.log(`[marcação] #${row.id} pedido repetido ignorado`);
    return res.status(201).json({ booking: bookings.present(row), calendar: row.approval === 'pending' ? null : calendar.links(row), manageUrl: `/marcacao/${row.public_token}`, loyalty: await loyalty.loyaltyForBooking(db, row, clock.now()) });
  }
  console.log(`[marcação] #${row.id} online: ${row.service_name} com ${row.barber_name} em ${row.start_at}`);
  // Notificações ao salão: nunca fazem falhar a marcação. Num servidor normal correm em segundo plano;
  // em funções (Netlify) o processo é congelado depois da resposta, por isso espera-se por elas (máx. 4 s).
  // ... e o email de confirmação à cliente, com o link para cancelar/remarcar
  await inBackground([whatsapp.notifyNewBooking(db, row), push.notifyNewBooking(db, row), clientEmails.sendConfirmation(db, row)]);
  // Também nos pedidos por aceitar: o horário fica guardado para a cliente
  res.status(201).json({ booking: bookings.present(row), calendar: row.approval === 'pending' ? null : calendar.links(row), manageUrl: `/marcacao/${row.public_token}`, loyalty: await loyalty.loyaltyForBooking(db, row, clock.now()) });
});

/* ---------- A cliente gere a sua marcação (link do email) ---------- */

async function manageRow(req) {
  const row = await bookings.getByToken(req.app.locals.db, req.params.token);
  if (!row) throw new HttpError(404, 'Marcação não encontrada. Verifique o link do email.');
  return row;
}

router.get('/manage/:token', async (req, res) => {
  const db = req.app.locals.db;
  const row = await manageRow(req);
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  res.json({ booking: await bookings.presentForClient(db, row, clock.now()), calendar: row.status === 'confirmed' && row.approval !== 'pending' ? calendar.links(row) : null, loyalty: await loyalty.loyaltyForBooking(db, row, clock.now()) });
});

// Dias e horas livres para remarcar: mesma cabeleireira e mesma duração; a própria marcação não ocupa
router.get('/manage/:token/days', async (req, res) => {
  const row = await manageRow(req);
  const { from, to } = req.query;
  if (!time.isValidDate(from) || !time.isValidDate(to) || to < from || time.diffDays(from, to) > 62) throw new HttpError(400, 'Intervalo de datas inválido.');
  const ignoreBookings = await bookings.requiresApproval(req.app.locals.db);
  res.json({ days: await availability.getDaysAvailability(req.app.locals.db, { from, to, durationMin: row.duration_min, now: clock.now(), barberId: row.no_preference ? null : row.barber_id, excludeBookingId: row.id, ignoreBookings }) });
});
router.get('/manage/:token/slots', async (req, res) => {
  const row = await manageRow(req);
  if (!time.isValidDate(req.query.date)) throw new HttpError(400, 'Data inválida.');
  const ignoreBookings = await bookings.requiresApproval(req.app.locals.db);
  const slots = await availability.getSlotsForDay(req.app.locals.db, { date: req.query.date, durationMin: row.duration_min, now: clock.now(), barberId: row.no_preference ? null : row.barber_id, excludeBookingId: row.id, ignoreBookings });
  res.json({ date: req.query.date, slots: slots.map((s) => s.time) });
});

router.post('/manage/:token/cancel', async (req, res) => {
  const db = req.app.locals.db;
  const row = await bookings.cancelByClient(db, req.params.token, clock.now());
  console.log(`[marcação] #${row.id} cancelada pela cliente`);
  await inBackground([whatsapp.notifyBookingChange(db, row, 'Cancelada pela cliente'), push.notifyBookingChange(db, row, 'Marcação cancelada pela cliente')]);
  res.json({ booking: await bookings.presentForClient(db, row, clock.now()) });
});

// A cliente responde à hora proposta pelo salão
router.post('/manage/:token/proposal', async (req, res) => {
  const db = req.app.locals.db;
  const accept = (req.body || {}).accept === true;
  const { row, accepted } = await bookings.respondProposal(db, req.params.token, accept, clock.now());
  console.log(`[marcação] #${row.id} proposta ${accepted ? 'aceite' : 'recusada'} pela cliente`);
  await inBackground([
    push.notifyBookingChange(db, row, accepted ? 'A cliente aceitou a hora proposta' : 'A cliente não aceitou a hora proposta'),
    ...(accepted ? [clientEmails.sendConfirmation(db, row)] : []),
  ]);
  res.json({ booking: await bookings.presentForClient(db, row, clock.now()), calendar: accepted ? calendar.links(row) : null });
});

router.post('/manage/:token/reschedule', async (req, res) => {
  const db = req.app.locals.db;
  const body = req.body || {};
  const row = await bookings.rescheduleByClient(db, req.params.token, { date: body.date, time: body.time }, clock.now());
  console.log(`[marcação] #${row.id} remarcada pela cliente para ${row.start_at}`);
  await inBackground([
    whatsapp.notifyBookingChange(db, row, 'Remarcada pela cliente'), push.notifyBookingChange(db, row, 'Marcação remarcada pela cliente'),
    clientEmails.sendConfirmation(db, row, { changed: true }),
  ]);
  res.json({ booking: bookings.present(row), calendar: row.approval === 'pending' ? null : calendar.links(row), manageUrl: `/marcacao/${row.public_token}` });
});

// Evento de calendário (.ics) da marcação. Só com o código aleatório da própria marcação.
// Ficha de anamnese capilar (a cliente preenche num link): perguntas e envio
router.get('/ficha', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  // Link pessoal (?t=...): o nome e o telemóvel da cliente já vêm preenchidos
  const prefill = req.query.t ? await anamnese.prefillForToken(req.app.locals.db, String(req.query.t)) : null;
  res.json({ shopName: config.shopName, sections: anamneseDef.publicDefinition(), privacyUrl: '/privacidade', prefill });
});
router.post('/ficha', async (req, res) => {
  const r = await anamnese.submit(req.app.locals.db, req.body, clock.now());
  console.log('[ficha] anamnese recebida');
  const db = req.app.locals.db;
  await inBackground([push.sendToAll(db, { title: 'Nova ficha de anamnese', body: r.name, url: config.adminPath, tag: 'ficha-anamnese' }, { kind: 'anamnese', audience: { scope: null } }).catch(() => {})]);
  res.status(201).json({ ok: true });
});

router.get('/calendar/:token.ics', async (req, res) => {
  const token = req.params.token;
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) throw new HttpError(404, 'Marcação não encontrada.');
  const row = await req.app.locals.db.get("SELECT * FROM bookings WHERE public_token = ? AND status = 'confirmed' AND (approval IS NULL OR approval <> 'pending')", token);
  if (!row) throw new HttpError(404, 'Marcação não encontrada ou cancelada.');
  res.set({
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': 'inline; filename="marcacao.ics"',
    // Sem no-store: o iPhone pode voltar a ler o ficheiro ao carregar em "Adicionar"
    'Cache-Control': 'private, max-age=600',
    'X-Robots-Tag': 'noindex',
  });
  res.send(calendar.icsFile(row, clock.now()));
});

module.exports = router;
