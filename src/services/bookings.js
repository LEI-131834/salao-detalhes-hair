'use strict';
const crypto = require('node:crypto');
const time = require('../lib/time');
const { HttpError, normalizeEmail, normalizeName, normalizePhone, cleanText, toInt } = require('../lib/validate');
const availability = require('./availability');
const { config } = require('../config');
const clock = require('../lib/clock');

const MIN = 60e3;
// Anti-abuso por email na marcação pública
const MAX_ACTIVE_FUTURE_PER_EMAIL = 3;
const MAX_CREATED_PER_EMAIL_24H = 5;

function formatPrice(cents) {
  return (cents / 100).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
}

/** A hora proposta pelo salão, em hora local. */
function proposalView(row) {
  const s = time.toLocalParts(row.proposed_start_at);
  const e = time.toLocalParts(row.proposed_end_at);
  return { date: s.date, time: s.time, endTime: e.time, dateLabel: time.formatDate(s.date), weekday: time.WEEKDAYS_LONG[s.weekday], longDateLabel: time.formatLongDate(s.date) };
}

/** A hora que a cliente pedia antes de mudar o pedido. */
function counterView(row) {
  const s = time.toLocalParts(row.counter_from_start_at);
  return { date: s.date, time: s.time, dateLabel: time.formatDate(s.date), weekday: time.WEEKDAYS_LONG[s.weekday] };
}

/** Mensagem da proposta para enviar à mão (WhatsApp ou SMS do telemóvel do salão). */
function proposalMessage(row) {
  const firstName = row.customer_name.split(' ')[0];
  const asked = time.toLocalParts(row.start_at);
  const p = proposalView(row);
  return `Olá ${firstName}! Recebemos o seu pedido de ${row.service_name} para ${time.WEEKDAYS[asked.weekday]}, ${time.formatDate(asked.date)} às ${asked.time}, mas nessa hora não temos vaga. ` +
    `Podemos ${p.weekday}, ${p.dateLabel} às ${p.time}? Pode aceitar ou escolher outra hora aqui: ${config.baseUrl}/marcacao/${row.public_token}`;
}

function whatsappLinks(row, local) {
  if (!row.customer_phone) return null;
  const phone = `351${row.customer_phone}`;
  const firstName = row.customer_name.split(' ')[0];
  const when = `${time.WEEKDAYS[local.weekday]}, ${time.formatDate(local.date)} às ${local.time}`;
  const withBarber = row.barber_name && !row.no_preference ? ` com ${row.barber_name}` : '';
  const confirm = `Olá ${firstName}! A sua marcação na ${config.shopName} está confirmada: ${row.service_name}${withBarber}, ${when}. Até já!`;
  const reminder = `Olá ${firstName}! Lembrete da sua marcação na ${config.shopName}: ${row.service_name}${withBarber}, ${when}. Se não puder vir, avise-nos por favor.`;
  const decline = `Olá ${firstName}! Obrigado pelo seu pedido de marcação na ${config.shopName} (${row.service_name}${withBarber}, ${when}). ` +
    `Infelizmente não temos vaga nesse horário. Se quiser, escolha outro dia ou hora em ${config.baseUrl}. Pedimos desculpa!`;
  const links = {
    confirm: `https://wa.me/${phone}?text=${encodeURIComponent(confirm)}`,
    reminder: `https://wa.me/${phone}?text=${encodeURIComponent(reminder)}`,
    decline: `https://wa.me/${phone}?text=${encodeURIComponent(decline)}`,
  };
  // SMS: abre as mensagens do telemóvel com o número da cliente, sem nada escrito (cada um escreve o que quiser)
  links.sms = `sms:+${phone}`;
  if (row.proposed_start_at && row.approval === 'pending') {
    const msg = proposalMessage(row);
    links.proposal = `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`;
  }
  if (config.googleReviewUrl) {
    const review = `Olá ${firstName}! Obrigado pela visita. Se gostou do resultado, deixe-nos uma avaliação no Google, ajuda-nos muito: ${config.googleReviewUrl}

${config.shopName}`;
    links.review = `https://wa.me/${phone}?text=${encodeURIComponent(review)}`;
  }
  return links;
}

/** Converte uma linha da BD para o formato da API (hora local de Lisboa). */
function present(row, { admin = false } = {}) {
  const local = time.toLocalParts(row.start_at);
  const localEnd = time.toLocalParts(row.end_at);
  const base = {
    id: row.id,
    serviceName: row.service_name,
    durationMin: row.duration_min,
    priceCents: row.price_cents,
    priceLabel: formatPrice(row.price_cents),
    date: local.date,
    time: local.time,
    endTime: localEnd.time,
    dateLabel: time.formatDate(local.date),
    weekday: time.WEEKDAYS_LONG[local.weekday],
    longDateLabel: time.formatLongDate(local.date),
    // Sem preferência: a cliente não vê a cabeleireira (o salão atribui e pode trocar)
    barberId: row.no_preference ? null : row.barber_id || null,
    barberName: row.no_preference ? null : row.barber_name || null,
    noPreference: !!row.no_preference,
    // Pedido online à espera de o salão aceitar ou recusar
    pending: row.approval === 'pending',
    // Hora proposta pelo salão, à espera da resposta da cliente
    proposal: row.proposed_start_at && row.approval === 'pending' ? proposalView(row) : null,
    // A cliente mudou ela própria o pedido: a hora que pedia antes
    counterFrom: row.counter_from_start_at && row.approval === 'pending' ? counterView(row) : null,
  };
  if (!admin) return base;
  return {
    ...base,
    barberId: row.barber_id || null,
    barberName: row.barber_name || null,
    serviceId: row.service_id,
    startAt: row.start_at,
    endAt: row.end_at,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    customerPhone: row.customer_phone,
    status: row.status,
    approval: row.approval || null,
    source: row.source,
    notes: row.notes,
    forcedOverlap: !!row.forced_overlap,
    reviewEmailSent: row.review_email_sent,
    createdAt: row.created_at,
    whatsapp: whatsappLinks(row, local),
    ended: row.end_at <= clock.now().toISOString(),
    reviewRequest: row.review_request || null,
    noShow: !!row.no_show,
    cancelledBy: row.cancelled_by || null,
    paid: row.paid_at ? { method: row.pay_method, amountCents: row.paid_cents, amountLabel: formatPrice(row.paid_cents || 0), tipCents: row.tip_cents || 0, tipLabel: formatPrice(row.tip_cents || 0), at: row.paid_at,
      voucherCode: row.voucher_code || null, voucherLabel: row.voucher_cents ? formatPrice(row.voucher_cents) : null, loyaltyReward: !!row.loyalty_reward } : null,
    // Ficou a dever (só enquanto não estiver paga)
    owed: !row.paid_at && row.owed_cents > 0 ? { cents: row.owed_cents, label: formatPrice(row.owed_cents) } : null,
    seriesId: row.series_id || null,
    reviewRequestAt: row.review_request_at || null,
  };
}

/** Valida o corpo de uma marcação pública. Lança HttpError 400 com erros por campo. */
function validatePublicInput(body = {}) {
  const errors = {};
  // Um serviço (serviceId) ou vários na mesma marcação (serviceIds, até 4)
  let serviceIds = Array.isArray(body.serviceIds) ? [...new Set(body.serviceIds.map((x) => toInt(x)))] : null;
  if (serviceIds && (!serviceIds.length || serviceIds.length > 4 || serviceIds.some((x) => !x))) { errors.serviceId = 'Escolha entre 1 e 4 serviços.'; serviceIds = null; }
  const serviceId = serviceIds ? serviceIds[0] : toInt(body.serviceId);
  if (!serviceId) errors.serviceId = 'Escolha um serviço.';
  // Cabeleireira opcional: vazio/"any" = sem preferência (fica com o primeiro livre)
  const barberId = [undefined, null, '', 'any'].includes(body.barberId) ? null : toInt(body.barberId);
  if (barberId !== null && !(barberId > 0)) errors.barberId = 'Escolha uma cabeleireira.';
  if (!time.isValidDate(body.date)) errors.date = 'Escolha um dia válido.';
  if (!time.isValidTime(body.time)) errors.time = 'Escolha uma hora válida.';
  const name = normalizeName(body.name);
  if (!name) errors.name = String(body.name || '').includes('�') ? 'O nome tem carateres inválidos. Escreva-o de novo.' : 'Indique o seu nome (pelo menos 2 caracteres).';
  const email = normalizeEmail(body.email);
  if (!email) errors.email = 'Indique um email válido.';
  const phone = normalizePhone(body.phone);
  if (!phone) errors.phone = 'Indique um telemóvel português válido (9 dígitos, começa por 9).';
  if (body.consent !== true && body.consent !== 'true' && body.consent !== 'on') {
    errors.consent = 'É necessário aceitar o tratamento de dados para marcar.';
  }
  if (Object.keys(errors).length) throw new HttpError(400, 'Verifique os campos assinalados.', { fields: errors });
  return { serviceId, serviceIds: serviceIds || [serviceId], barberId, date: body.date, time: body.time, name, email, phone };
}

/**
 * Valida o corpo de uma marcação manual (gestão). Email e telefone opcionais. A cabeleireira só pode
 * faltar quando há um único cabeleireira ativa (fica com ele) ou ao editar (mantém o da marcação).
 */
function validateManualInput(body = {}) {
  const errors = {};
  const serviceId = toInt(body.serviceId);
  if (!serviceId) errors.serviceId = 'Escolha um serviço.';
  const barberId = [undefined, null, ''].includes(body.barberId) ? null : toInt(body.barberId);
  if (barberId !== null && !(barberId > 0)) errors.barberId = 'Escolha a cabeleireira.';
  if (!time.isValidDate(body.date)) errors.date = 'Data inválida.';
  if (!time.isValidTime(body.time)) errors.time = 'Hora inválida.';
  const name = normalizeName(body.name);
  if (!name) errors.name = String(body.name || '').includes('�') ? 'O nome tem carateres inválidos. Escreva-o de novo.' : 'Nome obrigatório (pelo menos 2 caracteres).';
  let email = null;
  if (body.email && String(body.email).trim()) {
    email = normalizeEmail(body.email);
    if (!email) errors.email = 'Email inválido.';
  }
  let phone = null;
  if (body.phone && String(body.phone).trim()) {
    phone = normalizePhone(body.phone);
    if (!phone) errors.phone = 'Telemóvel inválido (9 dígitos, começa por 9).';
  }
  if (Object.keys(errors).length) throw new HttpError(400, 'Verifique os campos assinalados.', { fields: errors });
  return {
    serviceId, barberId, date: body.date, time: body.time, name, email, phone,
    notes: cleanText(body.notes, 300) || null,
    force: body.force === true || body.force === 'true',
    repeat: validateRepeat(body.repeat),
  };
}

/** Repetir: { everyWeeks: 1–8, count: 2–26 } ou nada. */
function validateRepeat(r) {
  if (!r || r === 'none') return null;
  const every = toInt(r.everyWeeks);
  const count = toInt(r.count);
  if (!(every >= 1 && every <= 8) || !(count >= 2 && count <= 26)) throw new HttpError(400, 'Repetição inválida (de 1 a 8 semanas, de 2 a 26 vezes).');
  return { everyWeeks: every, count };
}

/** Anti-abuso na marcação pública: limita marcações por email e por telemóvel. */
async function checkContactLimits(db, email, phone, now) {
  const nowIso = now.toISOString();
  const activeByPhone = (await db.get(
    "SELECT COUNT(*) AS n FROM bookings WHERE customer_phone = ? AND status = 'confirmed' AND start_at > ?", phone, nowIso
  )).n;
  if (activeByPhone >= MAX_ACTIVE_FUTURE_PER_EMAIL) {
    throw new HttpError(429, `Este telemóvel já tem ${activeByPhone} marcações ativas. Para marcar mais, contacte o salão.`);
  }
  const active = (await db.get(
    "SELECT COUNT(*) AS n FROM bookings WHERE customer_email = ? AND status = 'confirmed' AND start_at > ?", email, nowIso
  )).n;
  if (active >= MAX_ACTIVE_FUTURE_PER_EMAIL) {
    throw new HttpError(429, `Já tem ${active} marcações ativas. Para marcar mais, contacte o salão.`);
  }
  const since = new Date(now.getTime() - 24 * 3600e3).toISOString();
  const recent = (await db.get('SELECT COUNT(*) AS n FROM bookings WHERE customer_email = ? AND created_at > ?', email, since)).n;
  if (recent >= MAX_CREATED_PER_EMAIL_24H) {
    throw new HttpError(429, 'Foram feitas demasiadas marcações com este email nas últimas 24 horas. Tente mais tarde ou contacte o salão.');
  }
}

/**
 * Marcações feitas/alteradas na gestão: avisa de sobreposições, intervalo entre clientes,
 * bloqueios, fora de horas e passado. Sem `force` lança 409 (pode forçar); com `force` devolve 1.
 * `excludeBookingId`: ao editar, a própria marcação não conta como conflito.
 */
async function checkManualConflicts(t, { start, end, now, settings, force, barber, excludeBookingId = null, extraWarnings = [] }) {
  const opts = { excludeBookingId, barberId: barber.id };
  const conflicts = await availability.getBusyIntervals(t, start.toISOString(), end.toISOString(), opts);
  const warnings = [...extraWarnings];
  if (conflicts.some((c) => c.kind === 'booking')) warnings.push(`Sobrepõe-se a outra marcação de ${barber.name}.`);
  else if (settings.bufferMinutes > 0) {
    const pad = settings.bufferMinutes * MIN;
    const near = await availability.getBusyIntervals(t, new Date(start.getTime() - pad).toISOString(), new Date(end.getTime() + pad).toISOString(), opts);
    if (near.some((c) => c.kind === 'booking')) warnings.push(`Fica sem os ${settings.bufferMinutes} min de intervalo para outra marcação.`);
  }
  if (conflicts.some((c) => c.kind === 'block')) warnings.push('Sobrepõe-se a um horário bloqueado.');
  if (!(await availability.isWithinWorkingHours(t, start, end, barber))) warnings.push(`Fica fora do horário de ${barber.name} (pausa, folga ou salão fechado).`);
  if (end.getTime() <= now.getTime()) warnings.push('A marcação fica no passado.');
  if (!warnings.length) return 0;
  if (!force) throw new HttpError(409, `Atenção: ${warnings.join(' ')} Quer marcar mesmo assim?`, { code: 'CONFLICT', canForce: true, warnings });
  return 1;
}

/** O único cabeleireira ativa (salão de uma só cabeleireira), ou nada se houver vários. */
async function onlyBarber(t) {
  const team = await availability.getActiveBarbers(t);
  return team.length === 1 ? team[0] : undefined;
}

/**
 * Marcação feita na gestão sem escolher cabeleireira (salão com "uma só conta"): fica no primeiro lugar
 * que esteja livre a essa hora. Se estiverem todos ocupados, fica no primeiro e o aviso de conflito
 * normal ("Já há uma marcação...") pede confirmação antes de forçar.
 */
async function freePlaceFor(t, { service, start }) {
  const team = await availability.getActiveBarbers(t);
  if (team.length <= 1) return team[0];
  const end = new Date(start.getTime() + service.duration_min * MIN);
  for (const b of team) {
    const busy = await t.get(`SELECT 1 AS x FROM bookings WHERE barber_id = ? AND status = 'confirmed'
      AND (approval IS NULL OR approval <> 'pending') AND start_at < ? AND end_at > ? LIMIT 1`, b.id, end.toISOString(), start.toISOString());
    if (!busy) return b;
  }
  return team[0];
}

/**
 * "Sem preferência": entre as cabeleireiras livres à hora escolhida, fica o que tem menos marcações
 * nesse dia (reparte o trabalho); em caso de empate, o primeiro pela ordem da gestão.
 */
async function pickBarber(t, barberIds, date) {
  const barbers = (await availability.getActiveBarbers(t)).filter((b) => barberIds.includes(b.id));
  if (barbers.length <= 1) return barbers[0];
  const [from, to] = availability.dayBounds(date);
  const counts = Object.fromEntries((await t.all(
    "SELECT barber_id, COUNT(*) AS n FROM bookings WHERE status = 'confirmed' AND start_at >= ? AND start_at < ? GROUP BY barber_id", from, to
  )).map((r) => [r.barber_id, r.n]));
  return barbers.reduce((best, b) => ((counts[b.id] || 0) < (counts[best.id] || 0) ? b : best), barbers[0]);
}

/**
 * Cria uma marcação. Tudo corre numa transação de escrita (bloqueia outras escritas), que volta a
 * verificar a disponibilidade imediatamente antes do INSERT. Assim, duas marcações simultâneas no
 * mesmo slot nunca passam: a segunda recebe 409.
 *
 * input: já validado (validatePublicInput / validateManualInput)
 * opts:  { source: 'online'|'manual', now: Date, ip }
 */
async function createBooking(db, input, { source, now, ip = null }) {
  return db.tx(async (t) => {
    const ids = input.serviceIds && input.serviceIds.length ? input.serviceIds : [input.serviceId];
    const rows = [];
    for (const id of ids) {
      const s = await t.get('SELECT * FROM services WHERE id = ? AND active = 1', id);
      if (!s) throw new HttpError(400, 'Esse serviço não existe ou já não está disponível.', { fields: { serviceId: 'Serviço indisponível.' } });
      rows.push(s);
    }
    if (rows.length > 1 && source === 'online') {
      const multi = await t.get("SELECT value FROM settings WHERE key = 'multi_service_enabled'");
      if (multi && multi.value === '0') throw new HttpError(400, 'Escolha só um serviço, por favor.');
    }
    // Um serviço, ou a lista (a soma das durações e dos preços)
    const service = rows.length === 1 ? rows[0] : rows;

    const start = time.localToDate(input.date, input.time);
    // Horas inexistentes (ex.: 01:30 no dia em que a hora avança) são rejeitadas.
    if (time.toLocalParts(start).time !== input.time || time.toLocalParts(start).date !== input.date) {
      throw new HttpError(400, 'Essa hora não existe nesse dia (mudança de hora).');
    }
    const settings = await availability.getSettings(t);
    const overrides = await availability.getServiceOverrides(t);
    let forced = 0;
    let approval = null;
    let barber = null;
    let eff = service; // o serviço como esta cabeleireira o faz (duração e preço próprios)
    let end;

    if (source === 'online') {
      // Duplo toque ou pedido repetido por engano: a mesma cliente, no mesmo dia e hora, para o mesmo
      // serviço, não cria um segundo pedido; devolve o que já existe (e não se repetem avisos nem emails).
      const same = await t.get(
        `SELECT * FROM bookings WHERE status = 'confirmed' AND customer_phone = ? AND start_at = ? AND service_ids = ? AND lower(customer_name) = lower(?)`,
        input.phone, start.toISOString(), rows.map((r) => r.id).join(','), input.name);
      if (same) return Object.assign(same, { duplicate: true });
      if (start.getTime() <= now.getTime()) throw new HttpError(400, 'Não é possível marcar no passado.');
      if (start.getTime() < now.getTime() + settings.minNoticeMinutes * MIN) {
        throw new HttpError(400, `As marcações online têm de ser feitas com pelo menos ${settings.minNoticeMinutes} minutos de antecedência.`);
      }
      if (time.diffDays(time.todayLocal(now), input.date) > settings.maxAdvanceDays) {
        throw new HttpError(400, `Só é possível marcar até ${settings.maxAdvanceDays} dias de antecedência.`);
      }
      await checkNoShowLimit(t, input.email, input.phone, now);
      await checkContactLimits(t, input.email, input.phone, now);
      if (input.barberId) {
        const chosen = await availability.getBarber(t, input.barberId);
        if (!chosen) throw new HttpError(400, 'Essa cabeleireira já não está disponível. Escolha outro, por favor.', { fields: { barberId: 'Cabeleireira indisponível.' } });
        if (!availability.effectiveService(service, chosen.id, overrides)) {
          throw new HttpError(400, `${chosen.name} não faz ${rows.length > 1 ? 'todos estes serviços' : 'este serviço'}. Escolha outra cabeleireira, por favor.`, { fields: { barberId: 'Não faz este serviço.' } });
        }
      }
      // Modo de pedidos: a cliente escolhe qualquer hora dentro do horário; o salão decide depois
      const requestMode = await requiresApproval(t);
      const free = await availability.getSlotsForDay(t, { date: input.date, service, now, barberId: input.barberId, ignoreBookings: requestMode });
      const slot = free.find((s) => s.start.getTime() === start.getTime());
      if (!slot && requestMode) throw new HttpError(400, 'Essa hora fica fora do horário do salão. Escolha outra, por favor.', { code: 'SLOT_TAKEN' });
      if (!slot) {
        throw new HttpError(409, input.barberId
          ? 'Esse horário já não está disponível com esta cabeleireira. Escolha outra hora, por favor.'
          : 'Esse horário já não está disponível. Escolha outra hora, por favor.', { code: 'SLOT_TAKEN' });
      }
      let candidates = slot.barberIds;
      if (requestMode && !input.barberId) {
        // Sem preferência: fica com uma cabeleireira que esteja mesmo livre a essa hora, se houver
        const really = (await availability.getSlotsForDay(t, { date: input.date, service, now })).find((s) => s.start.getTime() === start.getTime());
        if (really) candidates = really.barberIds;
      }
      barber = await pickBarber(t, candidates, input.date);
      eff = availability.effectiveService(service, barber.id, overrides);
      end = new Date(start.getTime() + eff.duration_min * MIN);
      // Com aprovação ligada, fica "por aceitar" (o horário fica guardado até o salão decidir)
      if (requestMode) approval = 'pending';
    } else {
      const sharedTeam = !input.barberId && (await t.get("SELECT value FROM settings WHERE key = 'shared_team'") || {}).value === '1';
      barber = input.barberId ? await availability.getBarber(t, input.barberId, { activeOnly: false })
        : sharedTeam ? await freePlaceFor(t, { service, start }) : await onlyBarber(t);
      if (!barber) throw new HttpError(400, input.barberId ? 'Essa cabeleireira não existe.' : 'Escolha a cabeleireira.', { fields: { barberId: 'Cabeleireira inválida.' } });
      eff = availability.effectiveService(service, barber.id, overrides);
      const extraWarnings = eff ? [] : [`${barber.name} normalmente não faz este serviço.`];
      eff = eff || service;
      end = new Date(start.getTime() + eff.duration_min * MIN);
      await moveNoPreference(t, { barber, start, end, now });
      forced = await checkManualConflicts(t, { start, end, now, settings, force: input.force, barber, extraWarnings });
    }

    const info = await t.run(
      `INSERT INTO bookings (barber_id, barber_name, service_id, service_name, duration_min, price_cents, customer_name, customer_email, customer_phone,
                             start_at, end_at, status, source, notes, forced_overlap, optout_token, consent_at, created_ip, created_at, public_token, approval, series_id, service_ids, no_preference)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      barber.id, barber.name, rows[0].id, eff.name, eff.duration_min, eff.price_cents,
      input.name, input.email || null, input.phone || null,
      start.toISOString(), end.toISOString(), source, input.notes || null, forced,
      input.email ? crypto.randomBytes(24).toString('base64url') : null,
      source === 'online' ? now.toISOString() : null,
      ip, now.toISOString(), crypto.randomBytes(18).toString('base64url'), approval, source === 'manual' ? input.seriesId || null : null, rows.map((r) => r.id).join(','),
      source === 'online' && !input.barberId ? 1 : 0
    );
    return t.get('SELECT * FROM bookings WHERE id = ?', info.lastInsertRowid);
  });
}

/**
 * Altera uma marcação ativa (gestão): cabeleireira, serviço, dia, hora, cliente e notas. Corre numa
 * transação, com as mesmas verificações da marcação manual (sem contar com a própria marcação).
 * Se o serviço não mudar, mantém o nome, a duração e o preço com que foi marcada.
 */
async function updateBooking(db, id, input, { now }) {
  return db.tx(async (t) => {
    const row = await t.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", id);
    if (!row) throw new HttpError(404, 'Marcação não encontrada ou já cancelada.');
    let service = { id: row.service_id, name: row.service_name, duration_min: row.duration_min, price_cents: row.price_cents };
    let fresh = null; // o serviço atual (se mudou de serviço ou de cabeleireira, recalcula preço e duração)
    if (input.serviceId !== row.service_id) {
      fresh = await t.get('SELECT * FROM services WHERE id = ? AND active = 1', input.serviceId);
      if (!fresh) throw new HttpError(400, 'Esse serviço não existe ou já não está disponível.', { fields: { serviceId: 'Serviço indisponível.' } });
    }
    const start = time.localToDate(input.date, input.time);
    if (time.toLocalParts(start).time !== input.time || time.toLocalParts(start).date !== input.date) {
      throw new HttpError(400, 'Essa hora não existe nesse dia (mudança de hora).');
    }
    const settings = await availability.getSettings(t);
    // A cabeleireira atual serve mesmo que entretanto tenha sido desativado; para trocar, tem de estar ativo
    const barberId = input.barberId || row.barber_id;
    const barber = barberId ? await availability.getBarber(t, barberId, { activeOnly: barberId !== row.barber_id }) : await onlyBarber(t);
    if (!barber) throw new HttpError(400, 'Essa cabeleireira não existe ou está inativo.', { fields: { barberId: 'Cabeleireira indisponível.' } });
    const extraWarnings = [];
    if (fresh || barber.id !== row.barber_id) {
      const base = fresh || await t.get('SELECT * FROM services WHERE id = ?', row.service_id);
      if (base) {
        const eff = availability.effectiveService(base, barber.id, await availability.getServiceOverrides(t));
        if (!eff) extraWarnings.push(`${barber.name} normalmente não faz este serviço.`);
        service = eff || base;
      }
    }
    const end = new Date(start.getTime() + service.duration_min * MIN);
    await moveNoPreference(t, { barber, start, end, now, excludeBookingId: id });
    const forced = await checkManualConflicts(t, { start, end, now, settings, force: input.force, barber, excludeBookingId: id, extraWarnings });
    const optout = input.email ? (row.optout_token || crypto.randomBytes(24).toString('base64url')) : row.optout_token;
    await t.run(
      `UPDATE bookings SET barber_id = ?, barber_name = ?, service_id = ?, service_name = ?, duration_min = ?, price_cents = ?, customer_name = ?,
         customer_email = ?, customer_phone = ?, start_at = ?, end_at = ?, notes = ?, forced_overlap = ?, optout_token = ?,
         reminder_sent = CASE WHEN start_at <> ? THEN 0 ELSE reminder_sent END
       WHERE id = ?`,
      barber.id, barber.name, service.id, service.name, service.duration_min, service.price_cents, input.name,
      input.email || null, input.phone || null, start.toISOString(), end.toISOString(), input.notes || null, forced, optout, start.toISOString(), id
    );
    return t.get('SELECT * FROM bookings WHERE id = ?', id);
  });
}

/** Cancela (apaga logicamente) uma marcação. Nunca envia email de review depois disto. */
async function cancelBooking(db, id, now, { by = 'shop' } = {}) {
  const r = await db.run(
    `UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?,
       review_email_sent = CASE WHEN review_email_sent = 0 THEN -1 ELSE review_email_sent END,
       review_email_status = CASE WHEN review_email_sent = 0 THEN 'cancelled' ELSE review_email_status END
     WHERE id = ? AND status = 'confirmed'`,
    now.toISOString(), by, id
  );
  return r.changes > 0;
}

/* ---------- Aceitar ou recusar pedidos de marcação online ---------- */

/** Desligado por defeito: com '1', as marcações online ficam "por aceitar" até o salão decidir. */
async function requiresApproval(db) {
  const row = await db.get("SELECT value FROM settings WHERE key = 'require_approval'");
  return Boolean(row && row.value === '1');
}

async function setRequiresApproval(db, enabled) {
  if (typeof enabled !== 'boolean') throw new HttpError(400, 'Valor inválido.');
  await db.run("INSERT INTO settings (key, value) VALUES ('require_approval', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", enabled ? '1' : '0');
  return enabled;
}

/**
 * Avisos antes de aceitar um pedido: outra marcação já aceite da mesma cabeleireira à mesma hora,
 * bloqueios ou fora do horário. Vazio = pode aceitar sem problemas.
 */
async function approvalWarnings(t, row, now) {
  const barber = row.barber_id ? await availability.getBarber(t, row.barber_id, { activeOnly: false }) : null;
  if (!barber) return [];
  try {
    await checkManualConflicts(t, { start: new Date(row.start_at), end: new Date(row.end_at), now, settings: await availability.getSettings(t), force: false, barber, excludeBookingId: row.id });
    return [];
  } catch (e) {
    if (e.extra && e.extra.warnings) return e.extra.warnings;
    throw e;
  }
}

/** Outra cabeleireira ativa que faça o serviço e esteja livre à hora desta marcação, ou null. */
async function freeBarberFor(t, row, now) {
  const settings = await availability.getSettings(t);
  const overrides = await availability.getServiceOverrides(t);
  const service = await t.get('SELECT * FROM services WHERE id = ?', row.service_id);
  for (const b of await availability.getActiveBarbers(t)) {
    if (b.id === row.barber_id) continue;
    if (service && !availability.effectiveService(service, b.id, overrides)) continue;
    try {
      await checkManualConflicts(t, { start: new Date(row.start_at), end: new Date(row.end_at), now, settings, force: false, barber: b, excludeBookingId: row.id });
      return b;
    } catch (e) {
      if (!(e.extra && e.extra.warnings)) throw e;
    }
  }
  return null;
}

/**
 * Marcações "sem preferência" já aceites que ocupam esta cabeleireira em [start, end) passam para
 * outra que esteja livre nessa hora. A cliente não escolheu ninguém e não vê o nome, por isso a
 * troca é invisível para ela. As que não têm para onde ir ficam (e contam como conflito).
 */
async function moveNoPreference(t, { barber, start, end, now, excludeBookingId = null }) {
  if (!barber) return [];
  const rows = await t.all(
    `SELECT * FROM bookings WHERE status = 'confirmed' AND no_preference = 1 AND (approval IS NULL OR approval <> 'pending')
       AND barber_id = ? AND start_at < ? AND end_at > ? AND start_at > ? AND (? IS NULL OR id <> ?)`,
    barber.id, end.toISOString(), start.toISOString(), now.toISOString(), excludeBookingId, excludeBookingId
  );
  const moved = [];
  for (const r of rows) {
    const to = await freeBarberFor(t, r, now);
    if (!to) continue;
    await t.run('UPDATE bookings SET barber_id = ?, barber_name = ? WHERE id = ?', to.id, to.name, r.id);
    console.log(`[marcação] #${r.id} (sem preferência) passou de ${r.barber_name} para ${to.name}`);
    moved.push(r.id);
  }
  return moved;
}

/**
 * Prepara a aceitação de um pedido: se for "sem preferência" e a cabeleireira estiver ocupada,
 * passa o próprio pedido para a outra; senão, tenta libertar a cabeleireira movendo as
 * "sem preferência" já aceites. Devolve os avisos que ainda ficam.
 */
async function prepareAccept(t, row, now) {
  let warnings = await approvalWarnings(t, row, now);
  if (warnings.length && row.no_preference) {
    const other = await freeBarberFor(t, row, now);
    if (other) {
      await t.run('UPDATE bookings SET barber_id = ?, barber_name = ? WHERE id = ?', other.id, other.name, row.id);
      return [];
    }
  }
  if (warnings.length) {
    const barber = row.barber_id ? await availability.getBarber(t, row.barber_id, { activeOnly: false }) : null;
    if ((await moveNoPreference(t, { barber, start: new Date(row.start_at), end: new Date(row.end_at), now, excludeBookingId: row.id })).length) {
      warnings = await approvalWarnings(t, row, now);
    }
  }
  return warnings;
}

const PREVIEW = Symbol('preview');
/** Os avisos que a aceitação daria, sem mudar nada (a transação é sempre desfeita). */
async function previewAcceptWarnings(db, row, now) {
  let out = [];
  try {
    await db.tx(async (t) => { out = await prepareAccept(t, row, now); throw PREVIEW; });
  } catch (e) {
    if (e !== PREVIEW) throw e;
  }
  return out;
}

/** Aceita um pedido: passa a marcação normal. Se chocar com a agenda, só com `force`. */
async function acceptBooking(db, id, { now, force = false } = {}) {
  return db.tx(async (t) => {
    const row = await t.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed' AND approval = 'pending'", id);
    if (!row) throw new HttpError(404, 'Pedido não encontrado ou já tratado.');
    if (row.end_at <= (now || clock.now()).toISOString()) throw new HttpError(400, 'Este pedido já passou. Pode recusá-lo para o arquivar.');
    const warnings = await prepareAccept(t, row, now || clock.now());
    if (warnings.length && !force) {
      throw new HttpError(409, `Atenção: ${warnings.join(' ')} Aceitar mesmo assim?`, { code: 'CONFLICT', canForce: true, warnings });
    }
    await t.run("UPDATE bookings SET approval = 'accepted', forced_overlap = ?, counter_from_start_at = NULL WHERE id = ?", warnings.length ? 1 : 0, id);
    return present(await t.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
  });
}

/** Recusa um pedido: fica cancelado (o horário volta a ficar livre) e nunca recebe email de avaliação. */
async function declineBooking(db, id, now) {
  return db.tx(async (t) => {
    const r = await t.run(
      `UPDATE bookings SET status = 'cancelled', approval = 'declined', cancelled_at = ?,
         review_email_sent = CASE WHEN review_email_sent = 0 THEN -1 ELSE review_email_sent END,
         review_email_status = CASE WHEN review_email_sent = 0 THEN 'declined' ELSE review_email_status END
       WHERE id = ? AND status = 'confirmed' AND approval = 'pending'`,
      now.toISOString(), id
    );
    if (!r.changes) throw new HttpError(404, 'Pedido não encontrado ou já tratado.');
    return present(await t.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
  });
}

/** Horas livres a sério (sem pedidos por aceitar) para propor a uma cliente, na mesma cabeleireira e duração. */
async function freeSlotsForProposal(db, id, date, now) {
  const row = await db.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed' AND approval = 'pending'", id);
  if (!row) throw new HttpError(404, 'Pedido não encontrado ou já tratado.');
  if (!time.isValidDate(date)) throw new HttpError(400, 'Data inválida.');
  const slots = await availability.getSlotsForDay(db, { date, durationMin: row.duration_min, now, barberId: row.no_preference ? null : row.barber_id, excludeBookingId: row.id });
  return slots.map((s) => s.time);
}

/**
 * O salão propõe outra hora para um pedido (a pedida não dá). O pedido continua por aceitar até a
 * cliente responder; a hora proposta tem de estar mesmo livre na agenda. Propor de novo substitui.
 */
async function proposeTime(db, id, { date, time: hhmm } = {}, { now } = {}) {
  return db.tx(async (t) => {
    const row = await t.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed' AND approval = 'pending'", id);
    if (!row) throw new HttpError(404, 'Pedido não encontrado ou já tratado.');
    if (!time.isValidDate(date) || !time.isValidTime(hhmm)) throw new HttpError(400, 'Escolha um dia e uma hora válidos.');
    const start = time.localToDate(date, hhmm);
    if (time.toLocalParts(start).time !== hhmm) throw new HttpError(400, 'Essa hora não existe nesse dia (mudança de hora).');
    if (start.getTime() <= now.getTime()) throw new HttpError(400, 'Escolha uma hora no futuro.');
    const free = await availability.getSlotsForDay(t, { date, durationMin: row.duration_min, now, barberId: row.no_preference ? null : row.barber_id, excludeBookingId: row.id });
    const slot = free.find((s) => s.start.getTime() === start.getTime());
    if (!slot) throw new HttpError(409, 'Essa hora não está livre na agenda. Escolha outra, por favor.', { code: 'SLOT_TAKEN' });
    const end = new Date(start.getTime() + row.duration_min * MIN);
    await t.run('UPDATE bookings SET proposed_start_at = ?, proposed_end_at = ?, proposed_at = ? WHERE id = ?', start.toISOString(), end.toISOString(), now.toISOString(), id);
    return t.get('SELECT * FROM bookings WHERE id = ?', id);
  });
}

/**
 * A cliente responde à proposta pelo link da marcação. Aceitar: a marcação passa para a hora proposta e
 * fica confirmada (se a hora ainda estiver livre). Não aceitar: a proposta sai e o pedido continua por
 * tratar, para o salão propor outra ou recusar.
 */
async function respondProposal(db, token, accept, now) {
  return db.tx(async (t) => {
    const row = await getByToken(t, token);
    if (!row) throw new HttpError(404, 'Marcação não encontrada.');
    if (!row.proposed_start_at || row.status !== 'confirmed' || row.approval !== 'pending') throw new HttpError(409, 'Já não há nenhuma proposta para responder.');
    if (!accept) {
      await t.run('UPDATE bookings SET proposed_start_at = NULL, proposed_end_at = NULL, proposed_at = NULL WHERE id = ?', row.id);
      return { row: await t.get('SELECT * FROM bookings WHERE id = ?', row.id), accepted: false };
    }
    if (row.proposed_start_at <= now.toISOString()) throw new HttpError(409, 'A hora proposta já passou. O salão vai contactá-la.');
    const start = new Date(row.proposed_start_at);
    const local = time.toLocalParts(start);
    const free = await availability.getSlotsForDay(t, { date: local.date, durationMin: row.duration_min, now, barberId: row.no_preference ? null : row.barber_id, excludeBookingId: row.id });
    const slot = free.find((s) => s.start.getTime() === start.getTime());
    if (!slot) throw new HttpError(409, 'Pedimos desculpa: essa hora entretanto foi ocupada. O salão vai contactá-la com outra.', { code: 'SLOT_TAKEN' });
    let barber = { id: row.barber_id, name: row.barber_name };
    if (row.no_preference && !(row.barber_id && slot.barberIds.includes(row.barber_id))) barber = (await pickBarber(t, slot.barberIds, local.date)) || barber;
    await t.run(`UPDATE bookings SET start_at = proposed_start_at, end_at = proposed_end_at, barber_id = ?, barber_name = ?, approval = 'accepted', counter_from_start_at = NULL,
       proposed_start_at = NULL, proposed_end_at = NULL, proposed_at = NULL, reminder_sent = 0, reminder_sent_at = NULL WHERE id = ?`, barber.id, barber.name, row.id);
    return { row: await t.get('SELECT * FROM bookings WHERE id = ?', row.id), accepted: true };
  });
}

/** Dias que um pedido por tratar espera, depois da hora pedida, antes de ser arquivado sozinho. */
const STALE_PENDING_DAYS = 3;

/**
 * Arquiva os pedidos que ninguém tratou e cuja hora passou há mais de 3 dias: ficam como "não
 * tratados" no histórico da cliente (cancelados, sem email nem pedido de avaliação) e saem da lista.
 * Devolve quantos foram arquivados.
 */
async function expireStaleApprovals(db, now = clock.now()) {
  const limit = new Date(now.getTime() - STALE_PENDING_DAYS * 24 * 3600e3).toISOString();
  const r = await db.run(
    `UPDATE bookings SET status = 'cancelled', approval = 'expired', cancelled_at = ?, cancelled_by = 'system',
       review_email_sent = CASE WHEN review_email_sent = 0 THEN -1 ELSE review_email_sent END,
       review_email_status = CASE WHEN review_email_sent = 0 THEN 'expired' ELSE review_email_status END
     WHERE status = 'confirmed' AND approval = 'pending' AND MAX(end_at, COALESCE(proposed_end_at, end_at)) <= ?`, now.toISOString(), limit);
  return r.changes;
}

/** Pedidos por aceitar para o futuro, do mais próximo para o mais distante. Os já passados ficam na agenda como "por tratar". */
async function listPendingApprovals(db, now = clock.now()) {
  await expireStaleApprovals(db, now);
  const rows = await db.all("SELECT * FROM bookings WHERE status = 'confirmed' AND approval = 'pending' AND MAX(end_at, COALESCE(proposed_end_at, end_at)) > ? ORDER BY start_at LIMIT 100", now.toISOString());
  const out = [];
  for (const r of rows) out.push({ ...present(r, { admin: true }), warnings: await previewAcceptWarnings(db, r, now) });
  return out;
}

/** Pedidos que já passaram sem serem tratados (só se podem recusar, para os arquivar). Os mais recentes primeiro. */
async function listStaleApprovals(db, now = clock.now()) {
  await expireStaleApprovals(db, now);
  const rows = await db.all("SELECT * FROM bookings WHERE status = 'confirmed' AND approval = 'pending' AND MAX(end_at, COALESCE(proposed_end_at, end_at)) <= ? ORDER BY start_at DESC LIMIT 50", now.toISOString());
  return rows.map((r) => present(r, { admin: true }));
}

const REVIEW_REQUEST_DAYS = 7;

/**
 * Condição SQL (marcação com o alias "b"): a esta cliente — mesmo email ou mesmo telemóvel — já foi
 * pedida avaliação noutra marcação (email automático enviado/a enviar, ou pedido por WhatsApp).
 * Cada pessoa só pode avaliar uma vez no Google, por isso só se pede uma vez a cada cliente.
 */
const ALREADY_ASKED_SQL = `EXISTS (SELECT 1 FROM bookings o WHERE o.id <> b.id
    AND (o.review_email_sent IN (1, 2) OR o.review_request = 'whatsapp')
    AND ((b.customer_email IS NOT NULL AND b.customer_email <> '' AND lower(o.customer_email) = lower(b.customer_email))
      OR (b.customer_phone IS NOT NULL AND b.customer_phone <> '' AND o.customer_phone = b.customer_phone)))`;

/** Já foi pedida avaliação a esta cliente noutra marcação? */
async function alreadyAskedForReview(db, bookingId) {
  return Boolean(await db.get(`SELECT 1 AS x FROM bookings b WHERE b.id = ? AND ${ALREADY_ASKED_SQL}`, bookingId));
}

/**
 * Clientes atendidos nos últimos 7 dias, com telemóvel, a quem ainda não foi pedida avaliação
 * (nem por WhatsApp nem por email automático já enviado).
 */
async function listPendingReviewRequests(db, now) {
  const since = new Date(now.getTime() - REVIEW_REQUEST_DAYS * 24 * 3600e3).toISOString();
  const rows = await db.all(
    `SELECT * FROM bookings b
     WHERE status = 'confirmed' AND customer_phone IS NOT NULL AND review_request IS NULL AND no_show = 0
       AND (approval IS NULL OR approval <> 'pending')
       AND review_email_sent NOT IN (1, 2) AND end_at <= ? AND end_at > ?
       AND NOT ${ALREADY_ASKED_SQL}
     ORDER BY end_at DESC LIMIT 50`,
    now.toISOString(), since
  );
  // O mesma cliente com várias marcações na semana aparece uma vez só (a mais recente)
  const seen = new Set();
  return rows.filter((r) => !seen.has(r.customer_phone) && seen.add(r.customer_phone)).map((r) => present(r, { admin: true }));
}

/**
 * Marca o pedido de avaliação: 'whatsapp' (enviado) ou 'dismissed' (dispensado); null desfaz.
 * Se ficar pedido/dispensado, o email automático deixa de ser enviado (não pedir duas vezes).
 */
async function setReviewRequest(db, id, kind, now) {
  if (kind !== null && !['whatsapp', 'dismissed'].includes(kind)) throw new HttpError(400, 'Opção inválida.');
  return db.tx(async (t) => {
    const row = await t.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", id);
    if (!row) throw new HttpError(404, 'Marcação não encontrada.');
    await t.run('UPDATE bookings SET review_request = ?, review_request_at = ? WHERE id = ?', kind, kind ? now.toISOString() : null, id);
    if (kind) {
      await t.run("UPDATE bookings SET review_email_sent = -1, review_email_status = 'manual_' || ? WHERE id = ? AND review_email_sent = 0", kind, id);
    } else {
      await t.run("UPDATE bookings SET review_email_sent = 0, review_email_status = NULL WHERE id = ? AND review_email_sent = -1 AND review_email_status LIKE 'manual_%'", id);
    }
    return present(await t.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
  });
}

/* ---------- Faltas ---------- */

const NO_SHOW_WINDOW_DAYS = 365;

/** Condição SQL: o mesma cliente (email ou telemóvel). */
const SAME_CLIENT = `((? IS NOT NULL AND customer_phone = ?) OR (? IS NOT NULL AND lower(customer_email) = lower(?)))`;

/** Faltas de uma cliente no último ano. */
async function countNoShows(db, { email, phone }, now) {
  if (!email && !phone) return 0;
  const since = new Date(now.getTime() - NO_SHOW_WINDOW_DAYS * 24 * 3600e3).toISOString();
  return (await db.get(`SELECT COUNT(*) AS n FROM bookings WHERE no_show = 1 AND start_at > ? AND ${SAME_CLIENT}`,
    since, phone || null, phone || null, email || null, email || null)).n;
}

/** Bloqueia a marcação online a quem já faltou o número de vezes definido (0 = nunca bloqueia). */
async function checkNoShowLimit(db, email, phone, now) {
  const row = await db.get("SELECT value FROM settings WHERE key = 'no_show_limit'");
  const limit = Number(row && row.value) || 0;
  if (!limit) return;
  if ((await countNoShows(db, { email, phone }, now)) >= limit) {
    throw new HttpError(403, 'Não é possível marcar online. Por favor, contacte o salão para marcar.', { code: 'NO_SHOW_BLOCKED' });
  }
}

/**
 * Marca (ou desmarca) uma falta. Só para marcações que já começaram. Quem faltou não recebe
 * pedido de avaliação.
 */
async function setNoShow(db, id, noShow, now) {
  if (typeof noShow !== 'boolean') throw new HttpError(400, 'Valor inválido.');
  return db.tx(async (t) => {
    const row = await t.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", id);
    if (!row) throw new HttpError(404, 'Marcação não encontrada.');
    if (noShow && row.start_at > now.toISOString()) throw new HttpError(400, 'Só pode marcar a falta depois da hora da marcação.');
    await t.run('UPDATE bookings SET no_show = ? WHERE id = ?', noShow ? 1 : 0, id);
    if (noShow) await t.run("UPDATE bookings SET review_email_sent = -1, review_email_status = 'no_show' WHERE id = ? AND review_email_sent = 0", id);
    else await t.run("UPDATE bookings SET review_email_sent = 0, review_email_status = NULL WHERE id = ? AND review_email_sent = -1 AND review_email_status = 'no_show'", id);
    return present(await t.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
  });
}

/** Junta às marcações (já apresentadas) quantas vezes cada cliente faltou no último ano. */
async function withNoShowCounts(db, list, now) {
  const phones = [...new Set(list.map((b) => b.customerPhone).filter(Boolean))];
  const emails = [...new Set(list.map((b) => (b.customerEmail || '').toLowerCase()).filter(Boolean))];
  if (!phones.length && !emails.length) return list;
  const since = new Date(now.getTime() - NO_SHOW_WINDOW_DAYS * 24 * 3600e3).toISOString();
  const rows = await db.all(`SELECT customer_phone, lower(customer_email) AS email FROM bookings WHERE no_show = 1 AND start_at > ?
     AND (customer_phone IN (${phones.map(() => '?').join(',') || 'NULL'}) OR lower(customer_email) IN (${emails.map(() => '?').join(',') || 'NULL'}))`,
  since, ...phones, ...emails);
  return list.map((b) => ({
    ...b,
    noShowCount: rows.filter((r) => (b.customerPhone && r.customer_phone === b.customerPhone) || (b.customerEmail && r.email === b.customerEmail.toLowerCase())).length,
  }));
}

/* ---------- A cliente gere a sua marcação (link do email: cancelar ou remarcar) ---------- */

async function clientChangeHours(db) {
  const row = await db.get("SELECT value FROM settings WHERE key = 'client_change_hours'");
  const n = Number(row && row.value);
  return Number.isFinite(n) && n >= 0 ? n : 2;
}

async function getByToken(db, token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,40}$/.test(token)) return null;
  return db.get('SELECT * FROM bookings WHERE public_token = ?', token);
}

/** O que a cliente vê na página da sua marcação. */
async function presentForClient(db, row, now) {
  const hours = await clientChangeHours(db);
  const deadline = new Date(Date.parse(row.start_at) - hours * 3600e3);
  const active = row.status === 'confirmed';
  const past = row.start_at <= now.toISOString();
  return {
    ...present(row),
    barberId: row.no_preference ? null : row.barber_id || null,
    serviceId: row.service_id,
    customerName: row.customer_name,
    status: active ? (past ? 'past' : 'active') : 'cancelled',
    cancelledBy: row.cancelled_by || null,
    canChange: active && !past && now < deadline,
    changeHours: hours,
  };
}

function assertCanChange(view) {
  if (view.status === 'cancelled') throw new HttpError(409, 'Esta marcação já foi cancelada.');
  if (view.status === 'past') throw new HttpError(409, 'Esta marcação já passou.');
  if (!view.canChange) throw new HttpError(409, `Já não é possível alterar online (só até ${view.changeHours} h antes). Contacte o salão, por favor.`);
}

async function cancelByClient(db, token, now) {
  return db.tx(async (t) => {
    const row = await getByToken(t, token);
    if (!row) throw new HttpError(404, 'Marcação não encontrada.');
    assertCanChange(await presentForClient(t, row, now));
    await cancelBooking(t, row.id, now, { by: 'client' });
    return t.get('SELECT * FROM bookings WHERE id = ?', row.id);
  });
}

/** A cliente muda o dia/hora (mesmo serviço e mesma cabeleireira), com as regras das marcações online. */
async function rescheduleByClient(db, token, { date, time: hhmm }, now) {
  return db.tx(async (t) => {
    const row = await getByToken(t, token);
    if (!row) throw new HttpError(404, 'Marcação não encontrada.');
    assertCanChange(await presentForClient(t, row, now));
    if (!time.isValidDate(date) || !time.isValidTime(hhmm)) throw new HttpError(400, 'Escolha um dia e uma hora válidos.');
    const start = time.localToDate(date, hhmm);
    if (time.toLocalParts(start).time !== hhmm) throw new HttpError(400, 'Essa hora não existe nesse dia (mudança de hora).');
    const settings = await availability.getSettings(t);
    if (start.getTime() < now.getTime() + settings.minNoticeMinutes * MIN) throw new HttpError(400, 'Essa hora já não pode ser marcada online.');
    if (time.diffDays(time.todayLocal(now), date) > settings.maxAdvanceDays) throw new HttpError(400, `Só é possível marcar até ${settings.maxAdvanceDays} dias de antecedência.`);
    // Mesma duração com que foi marcada; o horário da própria marcação fica livre para a escolha
    // Modo de pedidos: qualquer hora do horário serve, e a alteração volta a ficar por aceitar
    const requestMode = await requiresApproval(t);
    const barberId = row.no_preference ? null : row.barber_id;
    const free = await availability.getSlotsForDay(t, { date, durationMin: row.duration_min, now, barberId, excludeBookingId: row.id, ignoreBookings: requestMode });
    const slot = free.find((s) => s.start.getTime() === start.getTime());
    if (!slot) {
      if (requestMode) throw new HttpError(400, 'Essa hora fica fora do horário do salão. Escolha outra, por favor.', { code: 'SLOT_TAKEN' });
      throw new HttpError(409, 'Esse horário já não está disponível. Escolha outra hora, por favor.', { code: 'SLOT_TAKEN' });
    }
    const end = new Date(start.getTime() + row.duration_min * MIN);
    let barber = { id: row.barber_id, name: row.barber_name };
    if (row.no_preference) {
      // Prefere uma cabeleireira que esteja mesmo livre a essa hora
      const really = (await availability.getSlotsForDay(t, { date, durationMin: row.duration_min, now, excludeBookingId: row.id })).find((s) => s.start.getTime() === start.getTime());
      barber = (await pickBarber(t, really ? really.barberIds : slot.barberIds, date)) || barber;
    }
    await t.run(`UPDATE bookings SET start_at = ?, end_at = ?, barber_id = ?, barber_name = ?, reminder_sent = 0, reminder_sent_at = NULL, proposed_start_at = NULL, proposed_end_at = NULL, proposed_at = NULL,
       counter_from_start_at = CASE WHEN ? THEN COALESCE(counter_from_start_at, ?) ELSE counter_from_start_at END,
       approval = CASE WHEN ? THEN 'pending' ELSE approval END WHERE id = ?`, start.toISOString(), end.toISOString(), barber.id, barber.name, requestMode ? 1 : 0, row.start_at, requestMode ? 1 : 0, row.id);
    return t.get('SELECT * FROM bookings WHERE id = ?', row.id);
  });
}

/* ---------- Caixa ---------- */

const PAY_METHODS = ['dinheiro', 'mbway', 'cartao', 'outro'];
const PAY_LABELS = { dinheiro: 'Dinheiro', mbway: 'MB Way', cartao: 'Cartão', outro: 'Outro', vale: 'Vale de oferta', fidelizacao: 'Corte grátis (fidelização)' };

function parseCents(v, field) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const s = String(v).trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) throw new HttpError(400, 'Valor inválido (ex.: 12,50).', { fields: { [field]: 'Valor inválido.' } });
  return Math.round(Number(s) * 100);
}

/** Regista o pagamento: método, valor cobrado (por defeito o preço) e gorjeta. */
async function setPayment(db, id, body = {}, now) {
  const method = body.method;
  if (!PAY_METHODS.includes(method)) throw new HttpError(400, 'Escolha como pagou.', { fields: { method: 'Escolha o método.' } });
  return db.tx(async (t) => {
    const row = await t.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", id);
    if (!row) throw new HttpError(404, 'Marcação não encontrada.');
    const amount = parseCents(body.amount, 'amount');
    const tip = parseCents(body.tip, 'tip') || 0;
    await t.run('UPDATE bookings SET paid_at = ?, pay_method = ?, paid_cents = ?, tip_cents = ?, no_show = 0 WHERE id = ?',
      now.toISOString(), method, amount != null ? amount : row.price_cents, tip, id);
    return present(await t.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
  });
}

async function clearPayment(db, id) {
  const r = await db.run("UPDATE bookings SET paid_at = NULL, pay_method = NULL, paid_cents = NULL, tip_cents = 0 WHERE id = ? AND status = 'confirmed'", id);
  if (!r.changes) throw new HttpError(404, 'Marcação não encontrada.');
  return present(await db.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
}

/* ---------- Marcações repetidas ---------- */

/**
 * Marcação manual repetida: a primeira como uma marcação normal (com os mesmos avisos e a opção de
 * forçar); as seguintes, de X em X semanas, só onde estiver livre (as ocupadas são saltadas e listadas).
 */
async function createSeries(db, input, { now, ip = null }) {
  const seriesId = crypto.randomBytes(9).toString('base64url');
  const first = await createBooking(db, { ...input, seriesId }, { source: 'manual', now, ip });
  const created = [first];
  const skipped = [];
  for (let i = 1; i < input.repeat.count; i++) {
    const date = time.addDays(input.date, i * 7 * input.repeat.everyWeeks);
    try {
      created.push(await createBooking(db, { ...input, date, force: false, seriesId }, { source: 'manual', now, ip }));
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      skipped.push({ date, dateLabel: time.formatDate(date), reason: e.message.replace(/^Atenção: /, '').replace(/ Quer marcar mesmo assim\?$/, '') });
    }
  }
  return { created, skipped, seriesId };
}

/** Apaga esta marcação e as seguintes da mesma série (as já passadas ficam). */
async function cancelSeriesFrom(db, id, now) {
  const row = await db.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", id);
  if (!row) throw new HttpError(404, 'Marcação não encontrada ou já cancelada.');
  if (!row.series_id) return (await cancelBooking(db, id, now)) ? [row.id] : [];
  const rows = await db.all("SELECT id FROM bookings WHERE series_id = ? AND status = 'confirmed' AND start_at >= ? ORDER BY start_at", row.series_id, row.start_at);
  const ids = [];
  for (const r of rows) if (await cancelBooking(db, r.id, now)) ids.push(r.id);
  return ids;
}

async function listBookings(db, fromDate, toDate, { includeCancelled = false } = {}) {
  const from = time.startOfLocalDay(fromDate).toISOString();
  const to = time.startOfLocalDay(time.addDays(toDate, 1)).toISOString();
  const rows = await db.all(
    `SELECT * FROM bookings WHERE start_at >= ? AND start_at < ? ${includeCancelled ? '' : "AND status = 'confirmed'"} ORDER BY start_at`,
    from, to
  );
  return rows.map((r) => present(r, { admin: true }));
}

module.exports = {
  proposeTime, respondProposal, freeSlotsForProposal, proposalMessage,
  alreadyAskedForReview,
  validatePublicInput, validateManualInput, createBooking, updateBooking, cancelBooking, listBookings, present, formatPrice,
  listPendingReviewRequests, setReviewRequest, pickBarber,
  setPayment, clearPayment, PAY_METHODS, PAY_LABELS, createSeries, cancelSeriesFrom,
  countNoShows, setNoShow, withNoShowCounts, getByToken, presentForClient, cancelByClient, rescheduleByClient, clientChangeHours,
  requiresApproval, setRequiresApproval, acceptBooking, declineBooking, listPendingApprovals, listStaleApprovals, expireStaleApprovals, STALE_PENDING_DAYS,
  MAX_ACTIVE_FUTURE_PER_EMAIL,
};
