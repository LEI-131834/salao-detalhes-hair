'use strict';
// Fotos de cada visita (como ficou o cabelo depois da sessão), para ver a evolução na ficha da cliente.
// Só a gestão as vê: não há nenhum link público. O JPEG já vem reduzido do browser.
const { HttpError } = require('../lib/validate');

const MAX_BYTES = 900 * 1024;
const MAX_PER_VISIT = 6;

const url = (r) => `/api/admin/photos/${r.id}?v=${Date.parse(r.created_at).toString(36)}`;
const present = (r) => ({ id: r.id, url: url(r), bookingId: r.booking_id, createdAt: r.created_at });

async function listForBooking(db, bookingId) {
  return (await db.all('SELECT id, booking_id, created_at FROM visit_photos WHERE booking_id = ? ORDER BY created_at, id', bookingId)).map(present);
}

/** Fotos de várias visitas de uma vez (ficha da cliente): { bookingId: [fotos] }. */
async function listForBookings(db, ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    if (!part.length) continue;
    const rows = await db.all(`SELECT id, booking_id, created_at FROM visit_photos WHERE booking_id IN (${part.map(() => '?').join(',')}) ORDER BY created_at, id`, ...part);
    for (const r of rows) (out[r.booking_id] = out[r.booking_id] || []).push(present(r));
  }
  return out;
}

/** Junta uma foto à visita. Verifica os bytes do ficheiro (JPEG), não o tipo declarado. */
async function addPhoto(db, bookingId, image, now) {
  const b = await db.get('SELECT id, status, start_at FROM bookings WHERE id = ?', bookingId);
  if (!b) throw new HttpError(404, 'Marcação não encontrada.');
  if (b.status === 'cancelled') throw new HttpError(400, 'Esta marcação foi cancelada.');
  if (b.start_at > now.toISOString()) throw new HttpError(400, 'A foto junta-se depois de a visita começar.');
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof image === 'string' ? image : '');
  if (!m) throw new HttpError(400, 'Formato de imagem inválido.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new HttpError(400, 'Formato de imagem inválido.');
  if (buf.length > MAX_BYTES) throw new HttpError(400, 'A foto é demasiado grande.');
  if ((await db.get('SELECT COUNT(*) AS n FROM visit_photos WHERE booking_id = ?', bookingId)).n >= MAX_PER_VISIT) {
    throw new HttpError(400, `Cada visita tem no máximo ${MAX_PER_VISIT} fotos. Apague alguma primeiro.`);
  }
  await db.run('INSERT INTO visit_photos (booking_id, data, created_at) VALUES (?, ?, ?)', bookingId, m[1], now.toISOString());
  return listForBooking(db, bookingId);
}

/** { bookingId, bytes } ou null. */
async function getPhoto(db, id) {
  const r = id ? await db.get('SELECT booking_id, data FROM visit_photos WHERE id = ?', id) : null;
  return r ? { bookingId: r.booking_id, bytes: Buffer.from(r.data, 'base64') } : null;
}

async function bookingOf(db, id) {
  const r = id ? await db.get('SELECT booking_id FROM visit_photos WHERE id = ?', id) : null;
  return r ? r.booking_id : null;
}

async function removePhoto(db, id) {
  const bookingId = await bookingOf(db, id);
  if (!bookingId) throw new HttpError(404, 'Foto não encontrada.');
  await db.run('DELETE FROM visit_photos WHERE id = ?', id);
  return { bookingId, photos: await listForBooking(db, bookingId) };
}

module.exports = { listForBooking, listForBookings, addPhoto, getPhoto, bookingOf, removePhoto, MAX_PER_VISIT };
