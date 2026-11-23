'use strict';
const time = require('../lib/time');

const MIN = 60e3;

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Segmentos de trabalho de um dia (em ms UTC), já descontada a pausa.
 * hours: { closed, open_time, close_time, break_start, break_end } em hora de Lisboa.
 */
function workSegments(date, hours) {
  if (!hours || hours.closed || !hours.open_time || !hours.close_time) return [];
  const open = time.localToDate(date, hours.open_time).getTime();
  const close = time.localToDate(date, hours.close_time).getTime();
  if (close <= open) return [];
  if (hours.break_start && hours.break_end) {
    const bs = Math.max(open, time.localToDate(date, hours.break_start).getTime());
    const be = Math.min(close, time.localToDate(date, hours.break_end).getTime());
    if (be > bs) return [[open, bs], [be, close]].filter(([a, b]) => b > a);
  }
  return [[open, close]];
}

/**
 * Cálculo puro dos slots livres de um dia (para uma agenda, ou seja, uma cabeleireira).
 * - Slots de `stepMin` em `stepMin` minutos a partir do início de cada segmento de trabalho.
 * - Um slot só existe se [início, início + duração) couber inteiro no segmento e não sobrepuser
 *   nenhum intervalo ocupado (marcações ativas e bloqueios).
 * - Entre duas marcações fica sempre um intervalo de pelo menos `bufferMin` minutos (limpar a
 *   cadeira e preparar a cliente seguinte), antes e depois. Não se aplica a bloqueios, pausas nem ao fecho.
 * - Respeita a antecedência mínima (minutos) e máxima (dias de calendário).
 * @returns {{time: string, start: Date, end: Date}[]}
 */
function computeSlots({ date, durationMin, hours, busy = [], now, minNoticeMin = 60, maxAdvanceDays = 60, stepMin = 15, bufferMin = 0 }) {
  if (!time.isValidDate(date) || !(durationMin > 0)) return [];
  const today = time.todayLocal(now);
  if (date < today) return [];
  if (time.diffDays(today, date) > maxAdvanceDays) return [];

  const earliest = now.getTime() + minNoticeMin * MIN;
  const dur = durationMin * MIN;
  const step = Math.max(5, stepMin) * MIN;
  const buffer = Math.max(0, bufferMin) * MIN;
  const slots = [];

  for (const [segStart, segEnd] of workSegments(date, hours)) {
    for (let t = segStart; t + dur <= segEnd; t += step) {
      if (t < earliest) continue;
      const end = t + dur;
      if (busy.some((b) => (b.kind === 'booking'
        ? overlaps(t - buffer, end + buffer, b.start, b.end)
        : overlaps(t, end, b.start, b.end)))) continue;
      slots.push({ time: time.toLocalParts(t).time, start: new Date(t), end: new Date(end) });
    }
  }
  return slots;
}

/* ---------- Cabeleireiras: folgas, horário próprio e serviços ---------- */

/** "1,3" -> Set {1, 3} (dias da semana em que a cabeleireira não trabalha) */
function parseDaysOff(v) {
  return new Set(String(v || '').split(',').map((x) => parseInt(x, 10)).filter((n) => n >= 0 && n <= 6));
}

/** Horários próprios de todas as cabeleireiras: { [barberId]: { [weekday]: linha } } */
async function getBarberHoursMap(db) {
  const map = {};
  for (const r of await db.all('SELECT * FROM barber_hours')) (map[r.barber_id] = map[r.barber_id] || {})[r.weekday] = r;
  return map;
}

/**
 * Horário de uma cabeleireira num dia: o horário próprio dele nesse dia da semana (se tiver) ou o da
 * salão; nos dias de folga está fechado.
 */
function barberHours(shopHours, barber, date, custom = {}) {
  if (!barber) return shopHours;
  const wd = time.weekdayOf(date);
  if (parseDaysOff(barber.days_off).has(wd)) return { ...(shopHours || {}), closed: 1 };
  const own = custom[barber.id] && custom[barber.id][wd];
  if (own) return { weekday: wd, closed: own.open_time && own.close_time ? 0 : 1, open_time: own.open_time, close_time: own.close_time, break_start: own.break_start, break_end: own.break_end };
  return shopHours;
}

/** Preço/duração próprios e serviços que cada cabeleireira não faz: { [barberId]: { [serviceId]: linha } } */
async function getServiceOverrides(db) {
  const map = {};
  for (const r of await db.all('SELECT * FROM barber_services')) (map[r.barber_id] = map[r.barber_id] || {})[r.service_id] = r;
  return map;
}

/**
 * O serviço tal como esta cabeleireira o faz (duração e preço próprios, se tiver), ou null se não o faz.
 * Sem cabeleireira, devolve o serviço normal. Com uma lista de serviços, a soma de todos.
 */
function effectiveService(service, barberId, overrides = {}) {
  if (!service) return null;
  // Vários serviços na mesma marcação: soma as durações e os preços (a cabeleireira tem de fazer todos)
  if (Array.isArray(service)) {
    const each = service.map((s) => effectiveService(s, barberId, overrides));
    if (!each.length || each.some((e) => !e)) return null;
    if (each.length === 1) return each[0];
    return { ...each[0], name: each.map((e) => e.name).join(' + '), duration_min: each.reduce((a, e) => a + e.duration_min, 0), price_cents: each.reduce((a, e) => a + e.price_cents, 0) };
  }
  const o = barberId && overrides[barberId] && overrides[barberId][service.id];
  if (!o) return service;
  if (!o.enabled) return null;
  return { ...service, duration_min: o.duration_min || service.duration_min, price_cents: o.price_cents != null ? o.price_cents : service.price_cents };
}

/** Cabeleireiras ativas (os que as clientes podem escolher), pela ordem definida na gestão. */
async function getActiveBarbers(db) {
  return db.all('SELECT * FROM barbers WHERE active = 1 AND deleted = 0 ORDER BY sort_order, id');
}

async function getBarber(db, id, { activeOnly = true } = {}) {
  if (!id) return undefined;
  return db.get(`SELECT * FROM barbers WHERE id = ? AND deleted = 0 ${activeOnly ? 'AND active = 1' : ''}`, id);
}

/* ---------- Acesso à BD ---------- */

async function getSettings(db) {
  const rows = await db.all('SELECT key, value FROM settings');
  const s = Object.fromEntries(rows.map((r) => [r.key, Number(r.value)]));
  return {
    minNoticeMinutes: Number.isFinite(s.min_notice_minutes) ? s.min_notice_minutes : 60,
    maxAdvanceDays: Number.isFinite(s.max_advance_days) ? s.max_advance_days : 60,
    slotStepMinutes: Number.isFinite(s.slot_step_minutes) ? s.slot_step_minutes : 15,
    bufferMinutes: Number.isFinite(s.buffer_minutes) ? s.buffer_minutes : 0,
  };
}

async function getWorkingHours(db) {
  const map = {};
  for (const r of await db.all('SELECT * FROM working_hours')) map[r.weekday] = r;
  return map;
}

/**
 * Intervalos ocupados (marcações confirmadas + bloqueios) que tocam [fromIso, toIso).
 * Os pedidos por aceitar nunca ocupam a agenda (pode haver vários pedidos para a mesma hora; o
 * salão escolhe). Com `ignoreBookings` (modo de pedidos: as clientes não veem a agenda) só contam
 * os bloqueios.
 * Com `barberId`: só a agenda dessa cabeleireira (as marcações dele e os bloqueios dele ou de toda a
 * salão). Marcações sem cabeleireira (antigas) contam para todos. Sem `barberId`: tudo.
 */
async function getBusyIntervals(db, fromIso, toIso, { excludeBookingId = null, barberId = null, ignoreBookings = false } = {}) {
  const bookings = ignoreBookings ? [] : await db.all(
    `SELECT id, barber_id, start_at, end_at FROM bookings
     WHERE status = 'confirmed' AND (approval IS NULL OR approval <> 'pending')
       AND start_at < ? AND end_at > ? AND (? IS NULL OR id <> ?)
       AND (? IS NULL OR barber_id IS NULL OR barber_id = ?)`,
    toIso, fromIso, excludeBookingId, excludeBookingId, barberId, barberId
  );
  const blocks = await db.all(
    `SELECT id, barber_id, start_at, end_at FROM time_blocks
     WHERE start_at < ? AND end_at > ? AND (? IS NULL OR barber_id IS NULL OR barber_id = ?)`,
    toIso, fromIso, barberId, barberId
  );
  return [
    ...bookings.map((b) => ({ kind: 'booking', id: b.id, barberId: b.barber_id, start: Date.parse(b.start_at), end: Date.parse(b.end_at) })),
    ...blocks.map((b) => ({ kind: 'block', id: b.id, barberId: b.barber_id, start: Date.parse(b.start_at), end: Date.parse(b.end_at) })),
  ];
}

/** Só os intervalos que contam para a cabeleireira indicada (filtra uma lista já carregada). */
function busyFor(busy, barberId) {
  return busy.filter((b) => b.barberId == null || b.barberId === barberId);
}

function dayBounds(date) {
  return [time.startOfLocalDay(date).toISOString(), time.startOfLocalDay(time.addDays(date, 1)).toISOString()];
}

/** Cabeleireiras a considerar: o escolhido (se existir e estiver ativo) ou todos os ativos ("sem preferência"). */
async function resolveBarbers(db, barberId) {
  if (barberId) {
    const b = await getBarber(db, barberId);
    return b ? [b] : [];
  }
  return getActiveBarbers(db);
}

/** Tudo o que o cálculo precisa, carregado de uma vez. */
async function loadContext(db, fromIso, toIso, { barberId, excludeBookingId, ignoreBookings }) {
  const [settings, hoursMap, busy, barbers, custom, overrides] = await Promise.all([
    getSettings(db), getWorkingHours(db), getBusyIntervals(db, fromIso, toIso, { excludeBookingId, ignoreBookings }),
    resolveBarbers(db, barberId), getBarberHoursMap(db), getServiceOverrides(db),
  ]);
  return { settings, hoursMap, busy, barbers, custom, overrides };
}

/**
 * Duração para cada cabeleireira: com `service`, a duração com que essa cabeleireira o faz (ou null se não
 * o faz); só com `durationMin`, essa duração para todos.
 */
function durationFor(ctx, barber, { service, durationMin }) {
  if (!service) return durationMin;
  const eff = effectiveService(service, barber.id, ctx.overrides);
  return eff ? eff.duration_min : null;
}

function slotsFor(ctx, barber, date, now, dur) {
  return computeSlots({
    date, durationMin: dur, now,
    busy: busyFor(ctx.busy, barber.id),
    hours: barberHours(ctx.hoursMap[time.weekdayOf(date)], barber, date, ctx.custom),
    minNoticeMin: ctx.settings.minNoticeMinutes,
    maxAdvanceDays: ctx.settings.maxAdvanceDays,
    stepMin: ctx.settings.slotStepMinutes,
    bufferMin: ctx.settings.bufferMinutes,
  });
}

/**
 * Slots livres de um dia. Com `barberId`, os dessa cabeleireira; sem ele, a união das horas em que
 * PELO MENOS UMA cabeleireira (que faça o serviço) está livre. Cada slot traz `barberIds`: quem está livre.
 * `excludeBookingId`: ao remarcar, a própria marcação não ocupa a agenda.
 */
async function getSlotsForDay(db, { date, durationMin, service = null, now, barberId = null, excludeBookingId = null, ignoreBookings = false }) {
  const [from, to] = dayBounds(date);
  const ctx = await loadContext(db, from, to, { barberId, excludeBookingId, ignoreBookings });
  const byTime = new Map();
  for (const barber of ctx.barbers) {
    const dur = durationFor(ctx, barber, { service, durationMin });
    if (!dur) continue;
    for (const s of slotsFor(ctx, barber, date, now, dur)) {
      const key = s.start.getTime();
      if (!byTime.has(key)) byTime.set(key, { ...s, barberIds: [] });
      byTime.get(key).barberIds.push(barber.id);
    }
  }
  return [...byTime.values()].sort((a, b) => a.start - b.start);
}

/** Para o calendário: que dias entre `from` e `to` (inclusive) têm pelo menos um slot livre. */
async function getDaysAvailability(db, { from, to, durationMin, service = null, now, barberId = null, excludeBookingId = null, ignoreBookings = false }) {
  const ctx = await loadContext(db, dayBounds(from)[0], dayBounds(to)[1], { barberId, excludeBookingId, ignoreBookings });
  const days = [];
  for (let d = from, i = 0; d <= to && i < 62; d = time.addDays(d, 1), i++) {
    let available = false;
    let closed = true;
    for (const barber of ctx.barbers) {
      const dur = durationFor(ctx, barber, { service, durationMin });
      if (!dur) continue;
      const bh = barberHours(ctx.hoursMap[time.weekdayOf(d)], barber, d, ctx.custom);
      if (bh && !bh.closed) closed = false;
      if (!available) available = slotsFor(ctx, barber, d, now, dur).length > 0;
    }
    days.push({ date: d, available, closed });
  }
  return days;
}

/** Verifica se [start, end) está inteiramente dentro do horário de trabalho do dia (sem pausa) da cabeleireira. */
async function isWithinWorkingHours(db, start, end, barber = null) {
  const { date } = time.toLocalParts(start);
  const hours = barberHours((await getWorkingHours(db))[time.weekdayOf(date)], barber, date, await getBarberHoursMap(db));
  return workSegments(date, hours).some(([a, b]) => start.getTime() >= a && end.getTime() <= b);
}

module.exports = {
  overlaps, workSegments, computeSlots, parseDaysOff, barberHours, effectiveService,
  getActiveBarbers, getBarber, getBarberHoursMap, getServiceOverrides,
  getSettings, getWorkingHours, getBusyIntervals, getSlotsForDay, getDaysAvailability, isWithinWorkingHours, dayBounds,
};
