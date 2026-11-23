'use strict';
// Ficha de cliente. Não há uma tabela de clientes: cada cliente é reconhecido nas marcações pelo
// telemóvel (ou, sem telemóvel, pelo email; sem os dois, pelo nome). Só as notas ficam numa tabela.
const time = require('../lib/time');
const { HttpError, cleanText, formatPhone } = require('../lib/validate');
const { formatPrice } = require('./bookings');
const visitPhotos = require('./visitPhotos');
const stock = require('./stock');
const { birthdayLabel } = require('./contactsImport');

/** Chave da cliente em SQL (mesma regra que clientKey). */
const KEY_SQL = `CASE WHEN customer_phone IS NOT NULL AND customer_phone <> '' THEN 'p:' || customer_phone
  WHEN customer_email IS NOT NULL AND customer_email <> '' THEN 'e:' || lower(customer_email)
  ELSE 'n:' || lower(trim(customer_name)) END`;

function clientKey(row) {
  if (row.customer_phone) return `p:${row.customer_phone}`;
  if (row.customer_email) return `e:${String(row.customer_email).toLowerCase()}`;
  return `n:${String(row.customer_name || '').trim().toLowerCase()}`;
}

function validKey(key) {
  if (typeof key !== 'string' || !/^[pen]:.{1,254}$/s.test(key)) throw new HttpError(400, 'Cliente inválido.');
  return key;
}

const dateLabel = (iso) => (iso ? time.formatDate(time.toLocalParts(iso).date) : null);

/**
 * Lista de clientes (mais recentes primeiro), com visitas, faltas, última visita, próxima marcação e
 * total gasto. Com `barberId`, só conta as marcações com essa cabeleireira.
 */
async function listClients(db, { q = '', barberId = null, now, limit = 300, offset = 0 }) {
  const nowIso = now.toISOString();
  const search = cleanText(q, 60).toLowerCase();
  const digits = search.replace(/\D/g, '');
  const rows = await db.all(`
    WITH b AS (
      SELECT ${KEY_SQL} AS ckey,
        customer_name AS name, MAX(start_at) AS last_any,
        MAX(customer_phone) AS phone, MAX(customer_email) AS email,
        SUM(CASE WHEN end_at <= ? AND no_show = 0 AND (approval IS NULL OR approval <> 'pending') THEN 1 ELSE 0 END) AS visits,
        SUM(no_show) AS no_shows,
        MAX(CASE WHEN end_at <= ? AND no_show = 0 AND (approval IS NULL OR approval <> 'pending') THEN start_at END) AS last_visit,
        MIN(CASE WHEN start_at > ? THEN start_at END) AS next_at,
        SUM(CASE WHEN end_at <= ? AND no_show = 0 AND (approval IS NULL OR approval <> 'pending') THEN COALESCE(paid_cents, price_cents) ELSE 0 END) AS spent,
        SUM(CASE WHEN paid_at IS NULL THEN owed_cents ELSE 0 END) AS owed
      FROM bookings
      WHERE status = 'confirmed' AND (? IS NULL OR barber_id = ?)
      GROUP BY ckey),
    allc AS (
      SELECT * FROM b
      UNION ALL
      SELECT client_key, name, NULL, phone, email, 0, 0, NULL, NULL, 0, 0 FROM client_contacts
      WHERE ? IS NULL AND client_key NOT IN (SELECT ckey FROM b))
    SELECT * FROM allc
    WHERE (? = '' OR lower(name) LIKE ? OR lower(COALESCE(email, '')) LIKE ? OR (? <> '' AND COALESCE(phone, '') LIKE ?))
    ORDER BY last_any IS NULL, last_any DESC, name COLLATE NOCASE
    LIMIT ? OFFSET ?`,
  nowIso, nowIso, nowIso, nowIso, barberId, barberId, barberId,
  search, `%${search}%`, `%${search}%`, digits, `%${digits}%`, Math.min(Math.max(1, limit), 300), Math.max(0, offset));
  const notes = Object.fromEntries((await db.all('SELECT client_key, notes, formula, allergies FROM client_notes')).map((r) => [r.client_key, r]));
  return rows.map((r) => ({
    key: r.ckey, name: r.name, phone: r.phone || null, phoneLabel: r.phone ? formatPhone(r.phone) : null, email: r.email || null,
    visits: r.visits || 0, noShows: r.no_shows || 0,
    lastVisit: dateLabel(r.last_visit), nextAt: r.next_at, nextLabel: r.next_at ? `${dateLabel(r.next_at)} às ${time.toLocalParts(r.next_at).time}` : null,
    spentCents: r.spent || 0, spentLabel: formatPrice(r.spent || 0),
    owedCents: r.owed || 0, owedLabel: r.owed ? formatPrice(r.owed) : null,
    hasNotes: Boolean(notes[r.ckey] && (notes[r.ckey].notes || notes[r.ckey].formula)),
    hasAlert: Boolean(notes[r.ckey] && notes[r.ckey].allergies),
  }));
}

/** Quantas clientes há (com a pesquisa e o filtro por cabeleireira), para "A mostrar 20 de 87". */
async function countClients(db, { q = '', barberId = null }) {
  const search = cleanText(q, 60).toLowerCase();
  const digits = search.replace(/\D/g, '');
  const r = await db.get(`
    WITH b AS (
      SELECT ${KEY_SQL} AS ckey, customer_name AS name, MAX(customer_phone) AS phone, MAX(customer_email) AS email
      FROM bookings WHERE status = 'confirmed' AND (? IS NULL OR barber_id = ?)
      GROUP BY ckey),
    allc AS (
      SELECT * FROM b
      UNION ALL
      SELECT client_key, name, phone, email FROM client_contacts WHERE ? IS NULL AND client_key NOT IN (SELECT ckey FROM b))
    SELECT COUNT(*) AS n FROM allc
    WHERE (? = '' OR lower(name) LIKE ? OR lower(COALESCE(email, '')) LIKE ? OR (? <> '' AND COALESCE(phone, '') LIKE ?))`, barberId, barberId, barberId, search, `%${search}%`, `%${search}%`, digits, `%${digits}%`);
  return r ? r.n : 0;
}

/** "hoje", "ontem", "há 5 dias", "há 3 semanas", "há 4 meses": há quanto tempo foi a última visita. */
function agoLabel(fromIso, now) {
  const days = Math.max(0, time.diffDays(time.toLocalParts(fromIso).date, time.todayLocal(now)));
  if (days === 0) return 'hoje';
  if (days === 1) return 'ontem';
  if (days < 14) return `há ${days} dias`;
  if (days < 60) return `há ${Math.round(days / 7)} semanas`;
  const months = Math.round(days / 30);
  return months < 12 ? `há ${months} meses` : months < 18 ? 'há 1 ano' : `há ${Math.round(months / 12)} anos`;
}

/** Ficha de uma cliente: dados, totais, notas e histórico (também canceladas e faltas). */
async function getClient(db, key, { barberId = null, now }) {
  validKey(key);
  const rows = await db.all(`SELECT * FROM bookings WHERE ${KEY_SQL} = ? AND (? IS NULL OR barber_id = ?) ORDER BY start_at DESC LIMIT 200`, key, barberId, barberId);
  const contact = await db.get('SELECT * FROM client_contacts WHERE client_key = ?', key);
  if (!rows.length) {
    if (!contact || barberId != null) throw new HttpError(404, 'Cliente não encontrado.');
    return contactOnlyCard(db, key, contact);
  }
  const nowIso = now.toISOString();
  const latest = rows[0];
  const done = rows.filter((r) => r.status === 'confirmed' && r.end_at <= nowIso && !r.no_show && r.approval !== 'pending');
  const notes = await db.get('SELECT notes, formula, allergies, updated_at FROM client_notes WHERE client_key = ?', key);
  const owed = rows.reduce((a, r) => a + (r.status === 'confirmed' && !r.paid_at ? r.owed_cents || 0 : 0), 0);
  // Serviço e cabeleireira mais frequentes
  const top = (field) => {
    const c = {};
    for (const r of done) if (r[field]) c[r[field]] = (c[r[field]] || 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  };
  return {
    key, name: latest.customer_name,
    phone: rows.find((r) => r.customer_phone)?.customer_phone || (contact && contact.phone) || null,
    email: rows.find((r) => r.customer_email)?.customer_email || (contact && contact.email) || null,
    birthday: contact ? birthdayLabel(contact.birthday) : null,
    visits: done.length,
    noShows: rows.filter((r) => r.no_show).length,
    cancelled: rows.filter((r) => r.status === 'cancelled').length,
    spentCents: done.reduce((a, r) => a + (r.paid_cents != null ? r.paid_cents : r.price_cents), 0),
    tipsCents: done.reduce((a, r) => a + (r.tip_cents || 0), 0),
    // O que ficou a dever (só marcações ainda não pagas)
    owedCents: owed, owedLabel: owed > 0 ? formatPrice(owed) : null,
    firstVisit: dateLabel(done.at(-1)?.start_at),
    lastVisit: dateLabel(done[0]?.start_at),
    lastVisitAgo: done[0] ? agoLabel(done[0].start_at, now) : null,
    favouriteService: top('service_name'),
    favouriteBarber: top('barber_name'),
    notes: notes ? notes.notes : '',
    formula: notes ? notes.formula : '',
    allergies: notes ? notes.allergies : '',
    notesUpdated: notes ? dateLabel(notes.updated_at) : null,
    history: await withPhotos(db, rows.map((r) => {
      const s = time.toLocalParts(r.start_at);
      const state = r.approval === 'expired' ? 'expired' : r.status === 'cancelled' ? 'cancelled' : r.no_show ? 'no_show' : r.approval === 'pending' ? 'pending' : r.end_at <= nowIso ? 'done' : 'upcoming';
      return {
        id: r.id, date: s.date, dateLabel: time.formatDate(s.date), time: s.time, serviceName: r.service_name, barberName: r.barber_name,
        priceLabel: formatPrice(r.paid_cents != null ? r.paid_cents : r.price_cents), state, paid: Boolean(r.paid_at), notes: r.notes || null,
        owedLabel: r.status === 'confirmed' && !r.paid_at && r.owed_cents > 0 ? formatPrice(r.owed_cents) : null,
      };
    })),
  };
}

/** Quem deve dinheiro (mais antigo primeiro), com o total e as marcações em dívida. Com `barberId`, só as dela. */
async function listDebtors(db, { barberId = null } = {}) {
  const rows = await db.all(`SELECT * FROM bookings WHERE status = 'confirmed' AND paid_at IS NULL AND owed_cents > 0
    AND (? IS NULL OR barber_id = ?) ORDER BY start_at`, barberId, barberId);
  const by = new Map();
  for (const r of rows) {
    const key = clientKey(r);
    const d = by.get(key) || { key, name: r.customer_name, phone: r.customer_phone || null, phoneLabel: r.customer_phone ? formatPhone(r.customer_phone) : null, owedCents: 0, visits: [] };
    d.owedCents += r.owed_cents;
    d.visits.push({ id: r.id, dateLabel: dateLabel(r.start_at), serviceName: r.service_name, owedLabel: formatPrice(r.owed_cents) });
    by.set(key, d);
  }
  const list = [...by.values()].map((d) => ({ ...d, owedLabel: formatPrice(d.owedCents) }));
  return { totalCents: list.reduce((a, d) => a + d.owedCents, 0), totalLabel: formatPrice(list.reduce((a, d) => a + d.owedCents, 0)), clients: list };
}

/** Ficha de uma cliente importada que ainda não tem marcações. */
async function contactOnlyCard(db, key, c) {
  const notes = await db.get('SELECT notes, formula, allergies, updated_at FROM client_notes WHERE client_key = ?', key);
  return {
    key, name: c.name, phone: c.phone || null, email: c.email || null, birthday: birthdayLabel(c.birthday),
    visits: 0, noShows: 0, cancelled: 0, spentCents: 0, tipsCents: 0, firstVisit: null, lastVisit: null, lastVisitAgo: null,
    favouriteService: null, favouriteBarber: null,
    notes: notes ? notes.notes : '', formula: notes ? notes.formula : '', allergies: notes ? notes.allergies : '',
    notesUpdated: notes ? dateLabel(notes.updated_at) : null, history: [], imported: true, importedFrom: c.source || null,
  };
}

/** Junta as fotos de cada visita ao histórico. */
async function withPhotos(db, history) {
  const ids = history.map((h) => h.id);
  const byBooking = await visitPhotos.listForBookings(db, ids);
  const products = await stock.usedForBookings(db, ids);
  return history.map((h) => ({ ...h, photos: byBooking[h.id] || [], products: products[h.id] || [] }));
}

const cleanNote = (v, max) => String(v == null ? '' : v).replace(/\r\n/g, '\n').slice(0, max).trim();

/**
 * Guarda a ficha: notas gerais, cor/fórmula e alergias/cuidados. Aceita só um texto (notas) ou um
 * objeto { notes, formula, allergies }. Tudo vazio apaga a ficha.
 */
async function setClientNotes(db, key, input, now) {
  validKey(key);
  const body = input && typeof input === 'object' ? input : { notes: input };
  const out = { notes: cleanNote(body.notes, 2000), formula: cleanNote(body.formula, 1000), allergies: cleanNote(body.allergies, 600) };
  if (!out.notes && !out.formula && !out.allergies) await db.run('DELETE FROM client_notes WHERE client_key = ?', key);
  else {
    await db.run(`INSERT INTO client_notes (client_key, notes, formula, allergies, updated_at) VALUES (?, ?, ?, ?, ?)
                  ON CONFLICT(client_key) DO UPDATE SET notes = excluded.notes, formula = excluded.formula, allergies = excluded.allergies, updated_at = excluded.updated_at`,
    key, out.notes, out.formula, out.allergies, now.toISOString());
  }
  return out;
}

/** Nota de uma visita (o que se fez: cor usada, tempos, produtos). Fica no histórico da cliente. */
async function setVisitNote(db, id, note) {
  const text = cleanNote(note, 500);
  const r = await db.run("UPDATE bookings SET notes = ? WHERE id = ? AND status = 'confirmed'", text || null, id);
  if (!r.changes) throw new HttpError(404, 'Marcação não encontrada.');
  return { notes: text };
}

/** A cabeleireira só abre fichas de clientes que já tiveram (ou têm) marcação com ele. */
async function clientHasBarber(db, key, barberId) {
  return Boolean(await db.get(`SELECT 1 AS x FROM bookings WHERE ${KEY_SQL} = ? AND barber_id = ? LIMIT 1`, validKey(key), barberId));
}

module.exports = { clientKey, listDebtors, listClients, countClients, getClient, setClientNotes, setVisitNote, clientHasBarber, KEY_SQL };
