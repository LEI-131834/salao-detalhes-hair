'use strict';
// Gestão: serviços, cabeleireiras, horário semanal, bloqueios e definições.
const time = require('../lib/time');
const { HttpError, cleanText, toInt } = require('../lib/validate');
const { formatPrice } = require('./bookings');
const availability = require('./availability');

/* ---------- Serviços ---------- */

function presentService(s) {
  return {
    id: s.id, name: s.name, durationMin: s.duration_min, priceCents: s.price_cents,
    priceLabel: formatPrice(s.price_cents), active: !!s.active, sortOrder: s.sort_order,
    category: s.category || '', description: s.description || '',
  };
}

async function listServices(db, { includeInactive = false } = {}) {
  // Na gestão aparecem pela ordem escolhida pelo salão (também os desativados); os apagados nunca
  const rows = await db.all(`SELECT * FROM services WHERE deleted = 0 ${includeInactive ? '' : 'AND active = 1'} ORDER BY sort_order, id`);
  return rows.map(presentService);
}

/** Aceita "12", "12,50", "12.5", 12.5 -> cêntimos */
function parsePriceToCents(v) {
  const s = String(v ?? '').trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

function validateService(body = {}) {
  const errors = {};
  const name = cleanText(body.name, 60);
  if (name.length < 2) errors.name = 'Nome com pelo menos 2 caracteres.';
  const duration = toInt(body.durationMin);
  if (!duration || duration < 5 || duration > 480 || duration % 5 !== 0) errors.durationMin = 'Duração entre 5 e 480 minutos, em múltiplos de 5.';
  const price = parsePriceToCents(body.price ?? (body.priceCents != null ? body.priceCents / 100 : ''));
  if (price === null) errors.price = 'Preço inválido (ex.: 12,50).';
  if (Object.keys(errors).length) throw new HttpError(400, 'Verifique os campos do serviço.', { fields: errors });
  return {
    name, duration, price, active: body.active === undefined ? 1 : (body.active === true || body.active === 'true' ? 1 : 0),
    category: cleanText(body.category, 30), description: cleanText(body.description, 90),
  };
}

async function createService(db, body) {
  const s = validateService(body);
  const order = (await db.get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM services')).n;
  const info = await db.run('INSERT INTO services (name, duration_min, price_cents, active, sort_order, category, description) VALUES (?, ?, ?, ?, ?, ?, ?)',
    s.name, s.duration, s.price, s.active, order, s.category, s.description);
  return presentService(await db.get('SELECT * FROM services WHERE id = ?', info.lastInsertRowid));
}

/** Serviços com os grupos juntos, pela ordem em que cada grupo aparece; os sem grupo no fim (como as clientes veem). */
function groupedOrder(rows) {
  const names = [];
  for (const r of rows) if (r.category && !names.includes(r.category)) names.push(r.category);
  return [...names.flatMap((g) => rows.filter((r) => r.category === g)), ...rows.filter((r) => !r.category)];
}

/**
 * Depois de mudar o grupo de um serviço: coloca-o no fim do novo grupo (ou no fim de tudo, se ficou sem
 * grupo ou o grupo é novo) e renumera a ordem. Assim mudar o grupo de um serviço nunca troca a ordem dos grupos.
 */
async function placeInGroup(db, id) {
  const rows = await db.all('SELECT id, category FROM services WHERE deleted = 0 ORDER BY sort_order, id');
  const me = rows.find((r) => r.id === id);
  if (!me) return;
  const ordered = groupedOrder(rows.filter((r) => r.id !== id));
  let at;
  if (!me.category) at = ordered.length;
  else {
    const last = ordered.map((r) => r.category).lastIndexOf(me.category);
    const firstPlain = ordered.findIndex((r) => !r.category);
    at = last >= 0 ? last + 1 : (firstPlain >= 0 ? firstPlain : ordered.length);
  }
  ordered.splice(at, 0, me);
  await db.tx(async (t) => { for (let i = 0; i < ordered.length; i++) await t.run('UPDATE services SET sort_order = ? WHERE id = ?', i, ordered[i].id); });
}

// Alterar um serviço não mexe nas marcações já feitas (guardam nome, duração e preço próprios).
async function updateService(db, id, body) {
  const s = validateService(body);
  const before = await db.get('SELECT category FROM services WHERE id = ? AND deleted = 0', id);
  const r = await db.run('UPDATE services SET name = ?, duration_min = ?, price_cents = ?, active = ?, category = ?, description = ? WHERE id = ? AND deleted = 0',
    s.name, s.duration, s.price, s.active, s.category, s.description, id);
  if (!r.changes) throw new HttpError(404, 'Serviço não encontrado.');
  if (before && (before.category || '') !== s.category) await placeInGroup(db, id);
  return presentService(await db.get('SELECT * FROM services WHERE id = ?', id));
}

/**
 * Apagar um serviço. Se já houver marcações com ele (histórico), fica só escondido para sempre
 * (as marcações guardam o próprio nome, duração e preço); senão é apagado de vez.
 */
async function deleteService(db, id) {
  return db.tx(async (t) => {
    const s = await t.get('SELECT id FROM services WHERE id = ? AND deleted = 0', id);
    if (!s) throw new HttpError(404, 'Serviço não encontrado.');
    const used = await t.get('SELECT 1 AS x FROM bookings WHERE service_id = ? LIMIT 1', id);
    if (used) await t.run('UPDATE services SET deleted = 1, active = 0 WHERE id = ?', id);
    else await t.run('DELETE FROM services WHERE id = ?', id);
    return { ok: true };
  });
}

/** Nova ordem dos serviços (a mesma que as clientes veem): lista com todos os ids, pela ordem desejada. */
async function reorderServices(db, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 200) throw new HttpError(400, 'Ordem inválida.');
  const wanted = ids.map((x) => toInt(x));
  const current = (await db.all('SELECT id FROM services WHERE deleted = 0')).map((r) => r.id);
  const same = wanted.length === current.length && new Set(wanted).size === wanted.length && wanted.every((x) => current.includes(x));
  if (!same) throw new HttpError(400, 'A lista de serviços mudou entretanto. Recarregue a página e tente de novo.');
  await db.tx(async (t) => {
    for (let i = 0; i < wanted.length; i++) await t.run('UPDATE services SET sort_order = ? WHERE id = ?', i, wanted[i]);
  });
  return listServices(db, { includeInactive: true });
}

/* ---------- Grupos de serviços ---------- */

/** Os grupos que existem, pela ordem em que aparecem (o do primeiro serviço vem primeiro). */
async function listServiceGroups(db) {
  const rows = await db.all("SELECT category, COUNT(*) AS n FROM services WHERE deleted = 0 AND category <> '' GROUP BY category ORDER BY MIN(sort_order)");
  return rows.map((r) => ({ name: r.category, count: r.n }));
}

/**
 * Muda a ordem dos grupos: os serviços de cada grupo ficam juntos, pela ordem dos grupos pedida, e
 * dentro de cada grupo mantêm a ordem que tinham. Os serviços sem grupo ficam no fim.
 */
async function reorderServiceGroups(db, names) {
  if (!Array.isArray(names) || !names.length || names.length > 100) throw new HttpError(400, 'Ordem inválida.');
  const wanted = names.map((n) => String(n));
  const current = (await listServiceGroups(db)).map((g) => g.name);
  const same = wanted.length === current.length && new Set(wanted).size === wanted.length && wanted.every((n) => current.includes(n));
  if (!same) throw new HttpError(400, 'A lista de grupos mudou entretanto. Recarregue a página e tente de novo.');
  const services = await db.all('SELECT id, category FROM services WHERE deleted = 0 ORDER BY sort_order, id');
  const ordered = [...wanted.flatMap((g) => services.filter((s) => s.category === g)), ...services.filter((s) => !s.category)];
  await db.tx(async (t) => {
    for (let i = 0; i < ordered.length; i++) await t.run('UPDATE services SET sort_order = ? WHERE id = ?', i, ordered[i].id);
  });
  return { groups: await listServiceGroups(db), services: await listServices(db, { includeInactive: true }) };
}

/** Elimina um grupo: os serviços dele não se apagam, passam para "Sem grupo". */
async function deleteServiceGroup(db, name) {
  const group = String(name == null ? '' : name);
  if (!group) throw new HttpError(400, 'Indique o grupo.');
  const r = await db.run("UPDATE services SET category = '' WHERE category = ?", group);
  if (!r.changes) throw new HttpError(404, 'Grupo não encontrado.');
  return { moved: r.changes, groups: await listServiceGroups(db), services: await listServices(db, { includeInactive: true }) };
}

/* ---------- Cabeleireiras ---------- */

function presentBarber(b) {
  const daysOff = [...availability.parseDaysOff(b.days_off)].sort();
  return {
    id: b.id, name: b.name, specialty: b.specialty || '', daysOff, active: !!b.active, sortOrder: b.sort_order, isOwner: !!b.is_owner, hasAccess: !!b.password_hash, commissionPct: b.commission_pct || 0,
    // Foto (endereço com versão: o browser guarda-a em cache e vai buscar a nova quando muda)
    photoUrl: b.photo_version ? `/api/barbers/${b.id}/photo?v=${encodeURIComponent(b.photo_version)}` : null,
    // Iniciais para o avatar (ex.: "João Silva" -> "JS")
    initials: b.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join(''),
  };
}

async function listBarbers(db, { includeInactive = false } = {}) {
  const rows = await db.all(`SELECT * FROM barbers WHERE deleted = 0 ${includeInactive ? '' : 'AND active = 1'} ORDER BY sort_order, id`);
  return rows.map(presentBarber);
}

/** Dona (acesso total). Pode haver mais do que uma, por exemplo duas sócias. */
async function setOwner(t, id, isOwner) {
  if (isOwner === true) await t.run('UPDATE barbers SET is_owner = 1 WHERE id = ?', id);
  else if (isOwner === false) await t.run('UPDATE barbers SET is_owner = 0 WHERE id = ?', id);
}

/** Comissão (% da faturação da cabeleireira): vazio = não mexe; 0 a 100. */
function parseCommission(v) {
  if (v === undefined || v === null || String(v).trim() === '') return undefined;
  const n = toInt(v);
  if (n === null || n < 0 || n > 100) throw new HttpError(400, 'Comissão entre 0 e 100 %.', { fields: { commissionPct: 'Entre 0 e 100.' } });
  return n;
}

function validateBarber(body = {}) {
  const errors = {};
  const name = cleanText(body.name, 40);
  if (name.length < 2) errors.name = 'Nome com pelo menos 2 caracteres.';
  const specialty = cleanText(body.specialty, 80) || null;
  const raw = Array.isArray(body.daysOff) ? body.daysOff : [];
  const days = [...new Set(raw.map((x) => toInt(x)))];
  if (days.some((d) => d === null || d < 0 || d > 6)) errors.daysOff = 'Dias de folga inválidos.';
  else if (days.length >= 7) errors.daysOff = 'A cabeleireira tem de trabalhar pelo menos um dia (para o tirar das marcações, desative-o).';
  if (Object.keys(errors).length) throw new HttpError(400, 'Verifique os dados da cabeleireira.', { fields: errors });
  return {
    name, specialty, daysOff: days.sort().join(','),
    active: body.active === undefined ? 1 : (body.active === true || body.active === 'true' ? 1 : 0),
    // undefined = não mexe; true/false = passa (ou deixa) de ser a dona
    isOwner: body.isOwner === undefined ? undefined : body.isOwner === true || body.isOwner === 'true',
    commissionPct: parseCommission(body.commissionPct),
  };
}

async function createBarber(db, body) {
  const b = validateBarber(body);
  return db.tx(async (t) => {
    const order = (await t.get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM barbers')).n;
    const info = await t.run('INSERT INTO barbers (name, specialty, days_off, active, sort_order) VALUES (?, ?, ?, ?, ?)',
      b.name, b.specialty, b.daysOff, b.active, order);
    await setOwner(t, info.lastInsertRowid, b.isOwner);
    return presentBarber(await t.get('SELECT * FROM barbers WHERE id = ?', info.lastInsertRowid));
  });
}

/**
 * Alterar uma cabeleireira não mexe nas marcações já feitas (guardam o nome com que foram marcadas).
 * Não deixa desativar o último cabeleireira ativa: sem nenhum, ninguém conseguiria marcar.
 */
async function updateBarber(db, id, body) {
  const b = validateBarber(body);
  return db.tx(async (t) => {
    const cur = await t.get('SELECT * FROM barbers WHERE id = ? AND deleted = 0', id);
    if (!cur) throw new HttpError(404, 'Cabeleireira não encontrada.');
    if (cur.active && !b.active) {
      const others = (await t.get('SELECT COUNT(*) AS n FROM barbers WHERE active = 1 AND deleted = 0 AND id <> ?', id)).n;
      if (!others) throw new HttpError(400, 'É preciso ter pelo menos uma cabeleireira ativa.');
    }
    await t.run('UPDATE barbers SET name = ?, specialty = ?, days_off = ?, active = ? WHERE id = ?', b.name, b.specialty, b.daysOff, b.active, id);
    if (b.commissionPct !== undefined) await t.run('UPDATE barbers SET commission_pct = ? WHERE id = ?', b.commissionPct, id);
    if (!b.active) await t.run('DELETE FROM sessions WHERE barber_id = ?', id); // desativado: sai logo da gestão
    await setOwner(t, id, b.isOwner);
    return presentBarber(await t.get('SELECT * FROM barbers WHERE id = ?', id));
  });
}

/**
 * O própria cabeleireira muda o seu perfil: nome, especialidade e folga semanal.
 * Nunca mexe em "ativo" nem em "dona", que são só da dona.
 */
async function updateBarberProfile(db, id, body = {}) {
  return db.tx(async (t) => {
    const cur = await t.get('SELECT * FROM barbers WHERE id = ? AND deleted = 0', id);
    if (!cur) throw new HttpError(404, 'Cabeleireira não encontrada.');
    const b = validateBarber({ name: body.name === undefined ? cur.name : body.name, specialty: body.specialty, daysOff: body.daysOff });
    await t.run('UPDATE barbers SET name = ?, specialty = ?, days_off = ? WHERE id = ?', b.name, b.specialty, b.daysOff, id);
    return presentBarber(await t.get('SELECT * FROM barbers WHERE id = ?', id));
  });
}

/**
 * Apagar uma cabeleireira. Com marcações futuras ativas não deixa (é preciso passá-las a outra cabeleireira
 * ou apagá-las primeiro). Com histórico fica só escondido; sem nada, é apagado de vez.
 */
async function deleteBarber(db, id, now) {
  return db.tx(async (t) => {
    const cur = await t.get('SELECT * FROM barbers WHERE id = ? AND deleted = 0', id);
    if (!cur) throw new HttpError(404, 'Cabeleireira não encontrada.');
    const others = (await t.get('SELECT COUNT(*) AS n FROM barbers WHERE active = 1 AND deleted = 0 AND id <> ?', id)).n;
    if (!others) throw new HttpError(400, 'É preciso ter pelo menos uma cabeleireira ativa.');
    const future = (await t.get("SELECT COUNT(*) AS n FROM bookings WHERE barber_id = ? AND status = 'confirmed' AND end_at > ?", id, now.toISOString())).n;
    if (future) {
      throw new HttpError(409, `${cur.name} ainda tem ${future} marcaç${future === 1 ? 'ão futura' : 'ões futuras'}. Passe-as a outra cabeleireira (Editar) ou apague-as antes de o remover. Também o pode só desativar.`);
    }
    await t.run('DELETE FROM time_blocks WHERE barber_id = ?', id);
    await t.run('DELETE FROM barber_photos WHERE barber_id = ?', id);
    await t.run('DELETE FROM barber_hours WHERE barber_id = ?', id);
    await t.run('DELETE FROM barber_services WHERE barber_id = ?', id);
    await t.run('DELETE FROM sessions WHERE barber_id = ?', id);
    await t.run('UPDATE barbers SET password_hash = NULL WHERE id = ?', id);
    const used = await t.get('SELECT 1 AS x FROM bookings WHERE barber_id = ? LIMIT 1', id);
    if (used) await t.run('UPDATE barbers SET deleted = 1, active = 0 WHERE id = ?', id);
    else await t.run('DELETE FROM barbers WHERE id = ?', id);
    return { ok: true };
  });
}

/* ---------- Horário próprio e serviços de cada cabeleireira ---------- */

/** Horário próprio e serviços (preço/duração próprios ou não faz) de cada cabeleireira, para a gestão. */
async function barberDetails(db) {
  const [custom, overrides] = await Promise.all([availability.getBarberHoursMap(db), availability.getServiceOverrides(db)]);
  const hours = {};
  for (const [bid, days] of Object.entries(custom)) {
    hours[bid] = Object.values(days).map((r) => ({ weekday: r.weekday, open: r.open_time, close: r.close_time, breakStart: r.break_start || '', breakEnd: r.break_end || '' }));
  }
  const services = {};
  for (const [bid, list] of Object.entries(overrides)) {
    services[bid] = Object.values(list).map((r) => ({ serviceId: r.service_id, enabled: !!r.enabled, priceCents: r.price_cents, durationMin: r.duration_min }));
  }
  return { hours, services };
}

/**
 * Horário próprio de uma cabeleireira: lista de dias { weekday, open, close, breakStart?, breakEnd? }.
 * Os dias que não vêm na lista seguem o horário do salão (as folgas definem-se à parte).
 */
async function updateBarberHours(db, id, days) {
  if (!Array.isArray(days) || days.length > 7) throw new HttpError(400, 'Horário inválido.');
  const rows = days.map((d) => {
    const wd = toInt(d.weekday);
    const label = time.WEEKDAYS_LONG[wd] || 'dia';
    if (wd === null || wd < 0 || wd > 6) throw new HttpError(400, 'Dia da semana inválido.');
    if (!time.isValidTime(d.open) || !time.isValidTime(d.close) || d.open >= d.close) {
      throw new HttpError(400, `${label}: a hora de entrada tem de ser anterior à de saída.`);
    }
    let bs = null;
    let be = null;
    if (d.breakStart || d.breakEnd) {
      if (!time.isValidTime(d.breakStart) || !time.isValidTime(d.breakEnd) || d.breakStart >= d.breakEnd || d.breakStart <= d.open || d.breakEnd >= d.close) {
        throw new HttpError(400, `${label}: a pausa tem de ficar dentro do horário.`);
      }
      bs = d.breakStart; be = d.breakEnd;
    }
    return [wd, d.open, d.close, bs, be];
  });
  if (new Set(rows.map((r) => r[0])).size !== rows.length) throw new HttpError(400, 'Dias da semana repetidos.');
  await db.tx(async (t) => {
    if (!(await t.get('SELECT id FROM barbers WHERE id = ? AND deleted = 0', id))) throw new HttpError(404, 'Cabeleireira não encontrada.');
    await t.run('DELETE FROM barber_hours WHERE barber_id = ?', id);
    for (const r of rows) await t.run('INSERT INTO barber_hours (barber_id, weekday, open_time, close_time, break_start, break_end) VALUES (?, ?, ?, ?, ?, ?)', id, ...r);
  });
  return (await barberDetails(db)).hours[id] || [];
}

/**
 * Serviços de uma cabeleireira: lista { serviceId, enabled, price?, durationMin? }. Preço e duração
 * vazios = os normais do serviço. Só se guardam as diferenças (serviços novos ficam ativos para todos).
 */
async function updateBarberServices(db, id, list) {
  if (!Array.isArray(list) || list.length > 200) throw new HttpError(400, 'Lista de serviços inválida.');
  const rows = [];
  for (const item of list) {
    const sid = toInt(item.serviceId);
    if (!sid) throw new HttpError(400, 'Serviço inválido.');
    const enabled = item.enabled !== false;
    let price = null;
    if (item.price !== undefined && item.price !== null && String(item.price).trim() !== '') {
      price = parsePriceToCents(item.price);
      if (price === null) throw new HttpError(400, 'Preço inválido (ex.: 12,50).');
    }
    let dur = null;
    if (item.durationMin !== undefined && item.durationMin !== null && String(item.durationMin).trim() !== '') {
      dur = toInt(item.durationMin);
      if (!dur || dur < 5 || dur > 480 || dur % 5 !== 0) throw new HttpError(400, 'Duração entre 5 e 480 minutos, em múltiplos de 5.');
    }
    if (!enabled || price !== null || dur !== null) rows.push([sid, enabled ? 1 : 0, price, dur]);
  }
  await db.tx(async (t) => {
    if (!(await t.get('SELECT id FROM barbers WHERE id = ? AND deleted = 0', id))) throw new HttpError(404, 'Cabeleireira não encontrada.');
    await t.run('DELETE FROM barber_services WHERE barber_id = ?', id);
    for (const r of rows) await t.run('INSERT INTO barber_services (barber_id, service_id, enabled, price_cents, duration_min) VALUES (?, ?, ?, ?, ?)', id, ...r);
  });
  return (await barberDetails(db)).services[id] || [];
}

/** Para as clientes: cabeleireiras que fazem o(s) serviço(s), com o preço e a duração de cada um. */
async function barbersForService(db, serviceId) {
  const ids = Array.isArray(serviceId) ? serviceId : [serviceId];
  const rows = [];
  for (const id of ids) {
    const s = await db.get('SELECT * FROM services WHERE id = ? AND active = 1 AND deleted = 0', id);
    if (!s) throw new HttpError(404, 'Serviço não encontrado.');
    rows.push(s);
  }
  const service = rows.length === 1 ? rows[0] : rows;
  const overrides = await availability.getServiceOverrides(db);
  const out = [];
  for (const b of await listBarbers(db)) {
    const eff = availability.effectiveService(service, b.id, overrides);
    if (eff) out.push({ ...b, durationMin: eff.duration_min, priceCents: eff.price_cents, priceLabel: formatPrice(eff.price_cents) });
  }
  return out;
}

/* ---------- Fotos das cabeleireiras ---------- */

const MAX_PHOTO_BYTES = 200 * 1024;

/**
 * Guarda a foto (já recortada em quadrado no browser) de uma cabeleireira. Só aceita JPEG em
 * data URL e verifica os bytes do ficheiro (não confia no tipo declarado).
 */
async function setBarberPhoto(db, id, image, now = new Date()) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof image === 'string' ? image : '');
  if (!m) throw new HttpError(400, 'Formato de imagem inválido.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new HttpError(400, 'Formato de imagem inválido.');
  if (buf.length > MAX_PHOTO_BYTES) throw new HttpError(400, 'A foto é demasiado grande.');
  const version = now.getTime().toString(36);
  return db.tx(async (t) => {
    const b = await t.get('SELECT id FROM barbers WHERE id = ? AND deleted = 0', id);
    if (!b) throw new HttpError(404, 'Cabeleireira não encontrada.');
    await t.run(`INSERT INTO barber_photos (barber_id, data, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT(barber_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`, id, m[1], now.toISOString());
    await t.run('UPDATE barbers SET photo_version = ? WHERE id = ?', version, id);
    return presentBarber(await t.get('SELECT * FROM barbers WHERE id = ?', id));
  });
}

async function removeBarberPhoto(db, id) {
  await db.tx(async (t) => {
    await t.run('DELETE FROM barber_photos WHERE barber_id = ?', id);
    await t.run('DELETE FROM barber_hours WHERE barber_id = ?', id);
    await t.run('DELETE FROM barber_services WHERE barber_id = ?', id);
    await t.run('UPDATE barbers SET photo_version = NULL WHERE id = ?', id);
  });
}

/** Bytes da foto (JPEG) de uma cabeleireira não apagada, ou null. */
async function getBarberPhoto(db, id) {
  const row = await db.get('SELECT p.data FROM barber_photos p JOIN barbers b ON b.id = p.barber_id WHERE p.barber_id = ? AND b.deleted = 0', id);
  return row ? Buffer.from(row.data, 'base64') : null;
}

/** Nova ordem das cabeleireiras (a mesma que as clientes veem). */
async function reorderBarbers(db, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 100) throw new HttpError(400, 'Ordem inválida.');
  const wanted = ids.map((x) => toInt(x));
  const current = (await db.all('SELECT id FROM barbers WHERE deleted = 0')).map((r) => r.id);
  const same = wanted.length === current.length && new Set(wanted).size === wanted.length && wanted.every((x) => current.includes(x));
  if (!same) throw new HttpError(400, 'A lista de cabeleireiras mudou entretanto. Recarregue a página e tente de novo.');
  await db.tx(async (t) => {
    for (let i = 0; i < wanted.length; i++) await t.run('UPDATE barbers SET sort_order = ? WHERE id = ?', i, wanted[i]);
  });
  return listBarbers(db, { includeInactive: true });
}

/* ---------- Horário semanal ---------- */

async function listWorkingHours(db) {
  const map = await availability.getWorkingHours(db);
  return [1, 2, 3, 4, 5, 6, 0].map((wd) => {
    const h = map[wd] || {};
    return {
      weekday: wd, label: time.WEEKDAYS_LONG[wd], closed: !h.open_time || !!h.closed,
      open: h.open_time || '', close: h.close_time || '', breakStart: h.break_start || '', breakEnd: h.break_end || '',
    };
  });
}

async function updateWorkingHours(db, days) {
  if (!Array.isArray(days) || days.length !== 7) throw new HttpError(400, 'É preciso enviar os 7 dias da semana.');
  const rows = days.map((d) => {
    const wd = toInt(d.weekday);
    const label = time.WEEKDAYS_LONG[wd] || 'dia';
    if (wd === null || wd < 0 || wd > 6) throw new HttpError(400, 'Dia da semana inválido.');
    if (d.closed === true || d.closed === 'true') return { weekday: wd, closed: 1, open_time: null, close_time: null, break_start: null, break_end: null };
    if (!time.isValidTime(d.open) || !time.isValidTime(d.close) || d.open >= d.close) {
      throw new HttpError(400, `${label}: a hora de abertura tem de ser anterior à de fecho.`);
    }
    let bs = null;
    let be = null;
    if (d.breakStart || d.breakEnd) {
      if (!time.isValidTime(d.breakStart) || !time.isValidTime(d.breakEnd) || d.breakStart >= d.breakEnd || d.breakStart <= d.open || d.breakEnd >= d.close) {
        throw new HttpError(400, `${label}: a pausa tem de ficar dentro do horário (início antes do fim).`);
      }
      bs = d.breakStart;
      be = d.breakEnd;
    }
    return { weekday: wd, closed: 0, open_time: d.open, close_time: d.close, break_start: bs, break_end: be };
  });
  if (new Set(rows.map((r) => r.weekday)).size !== 7) throw new HttpError(400, 'Dias da semana repetidos.');
  await db.tx(async (t) => {
    for (const r of rows) {
      await t.run(`INSERT INTO working_hours (weekday, closed, open_time, close_time, break_start, break_end)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(weekday) DO UPDATE SET closed = excluded.closed, open_time = excluded.open_time,
                     close_time = excluded.close_time, break_start = excluded.break_start, break_end = excluded.break_end`,
      r.weekday, r.closed, r.open_time, r.close_time, r.break_start, r.break_end);
    }
  });
  return listWorkingHours(db);
}

/* ---------- Bloqueios ---------- */

const BLOCK_SELECT = 'SELECT t.*, b.name AS barber_name FROM time_blocks t LEFT JOIN barbers b ON b.id = t.barber_id';

function presentBlock(b) {
  const s = time.toLocalParts(b.start_at);
  const e = time.toLocalParts(b.end_at);
  const allDay = s.time === '00:00' && e.time === '00:00';
  const lastDay = allDay ? time.addDays(e.date, -1) : e.date;
  let label;
  if (allDay) label = s.date === lastDay ? `${time.formatDate(s.date)} (dia inteiro)` : `${time.formatDate(s.date)} a ${time.formatDate(lastDay)} (dias inteiros)`;
  else if (s.date === e.date) label = `${time.formatDate(s.date)}, ${s.time}–${e.time}`;
  else label = `${time.formatDate(s.date)} ${s.time} a ${time.formatDate(e.date)} ${e.time}`;
  return { id: b.id, startAt: b.start_at, endAt: b.end_at, reason: b.reason, label, allDay,
    startDate: s.date, startTime: s.time, endDate: lastDay, endTime: e.time,
    barberId: b.barber_id || null, barberName: b.barber_name || null };
}

/**
 * body.kind = 'hours' -> { date, from, to }        (pausa, almoço, folga de umas horas)
 * body.kind = 'days'  -> { startDate, endDate }    (dia inteiro ou intervalo de datas, inclusive)
 * body.barberId       -> só essa cabeleireira; vazio = todo o salão
 */
async function createBlock(db, body = {}) {
  const reason = cleanText(body.reason, 120) || null;
  let barberId = null;
  if (body.barberId !== undefined && body.barberId !== null && body.barberId !== '' && body.barberId !== 'all') {
    barberId = toInt(body.barberId);
    if (!barberId || !(await availability.getBarber(db, barberId, { activeOnly: false }))) throw new HttpError(400, 'Cabeleireira inválida.');
  }
  let start;
  let end;
  if (body.kind === 'hours') {
    if (!time.isValidDate(body.date) || !time.isValidTime(body.from) || !time.isValidTime(body.to) || body.from >= body.to) {
      throw new HttpError(400, 'Indique o dia e um intervalo de horas válido (início antes do fim).');
    }
    start = time.localToDate(body.date, body.from);
    end = time.localToDate(body.date, body.to);
  } else if (body.kind === 'days') {
    const endDate = body.endDate || body.startDate;
    if (!time.isValidDate(body.startDate) || !time.isValidDate(endDate) || endDate < body.startDate) {
      throw new HttpError(400, 'Indique datas válidas (a data final não pode ser anterior à inicial).');
    }
    if (time.diffDays(body.startDate, endDate) > 366) throw new HttpError(400, 'O intervalo máximo é de um ano.');
    start = time.startOfLocalDay(body.startDate);
    end = time.startOfLocalDay(time.addDays(endDate, 1));
  } else {
    throw new HttpError(400, 'Tipo de bloqueio inválido.');
  }
  const info = await db.run('INSERT INTO time_blocks (start_at, end_at, reason, barber_id) VALUES (?, ?, ?, ?)', start.toISOString(), end.toISOString(), reason, barberId);
  const block = await db.get(`${BLOCK_SELECT} WHERE t.id = ?`, info.lastInsertRowid);
  const affected = (await db.get(
    "SELECT COUNT(*) AS n FROM bookings WHERE status = 'confirmed' AND start_at < ? AND end_at > ? AND (? IS NULL OR barber_id = ?)",
    block.end_at, block.start_at, barberId, barberId
  )).n;
  return { block: presentBlock(block), affectedBookings: affected };
}

async function listBlocks(db, { fromIso }) {
  return (await db.all(`${BLOCK_SELECT} WHERE t.end_at > ? ORDER BY t.start_at`, fromIso)).map(presentBlock);
}

async function deleteBlock(db, id) {
  return (await db.run('DELETE FROM time_blocks WHERE id = ?', id)).changes > 0;
}

/* ---------- Definições ---------- */

async function updateSettings(db, body = {}) {
  const notice = toInt(body.minNoticeMinutes);
  const advance = toInt(body.maxAdvanceDays);
  if (notice === null || notice < 0 || notice > 10080) throw new HttpError(400, 'Antecedência mínima entre 0 e 10080 minutos.');
  if (advance === null || advance < 1 || advance > 365) throw new HttpError(400, 'Antecedência máxima entre 1 e 365 dias.');
  // Intervalo entre clientes: opcional no pedido (mantém o valor atual se não vier)
  let buffer = null;
  if (body.bufferMinutes !== undefined && body.bufferMinutes !== '') {
    buffer = toInt(body.bufferMinutes);
    if (buffer === null || buffer < 0 || buffer > 60) throw new HttpError(400, 'Intervalo entre clientes entre 0 e 60 minutos.');
  }
  // De quantos em quantos minutos são oferecidas as horas (ex.: 30 → 10:00, 10:30, 11:00…). Opcional.
  let step = null;
  if (body.slotStepMinutes !== undefined && body.slotStepMinutes !== '') {
    step = toInt(body.slotStepMinutes);
    if (![10, 15, 20, 30, 60].includes(step)) throw new HttpError(400, 'As horas podem ser oferecidas de 10, 15, 20, 30 ou 60 em 60 minutos.');
  }
  const up = 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
  await db.tx(async (t) => {
    await t.run(up, 'min_notice_minutes', String(notice));
    await t.run(up, 'max_advance_days', String(advance));
    if (buffer !== null) await t.run(up, 'buffer_minutes', String(buffer));
    if (step !== null) await t.run(up, 'slot_step_minutes', String(step));
  });
  return availability.getSettings(db);
}

/* ---------- Pedidos de avaliação por WhatsApp (ligar/desligar) ---------- */

/** Desligado por defeito: só aparece na Agenda quando for ativado nas Definições. */
async function getWhatsappReviews(db) {
  const row = await db.get("SELECT value FROM settings WHERE key = 'whatsapp_reviews'");
  return Boolean(row && row.value === '1');
}

async function setWhatsappReviews(db, enabled) {
  if (typeof enabled !== 'boolean') throw new HttpError(400, 'Valor inválido.');
  await db.run("INSERT INTO settings (key, value) VALUES ('whatsapp_reviews', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", enabled ? '1' : '0');
  return enabled;
}

module.exports = {
  getWhatsappReviews, setWhatsappReviews,
  listServices, createService, updateService, deleteService, reorderServices, listServiceGroups, reorderServiceGroups, deleteServiceGroup, parsePriceToCents,
  listBarbers, createBarber, updateBarber, updateBarberProfile, deleteBarber, reorderBarbers, barberDetails, updateBarberHours, updateBarberServices, barbersForService, setBarberPhoto, removeBarberPhoto, getBarberPhoto,
  listWorkingHours, updateWorkingHours,
  createBlock, listBlocks, deleteBlock,
  updateSettings,
};
