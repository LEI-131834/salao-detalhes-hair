'use strict';
// Página de apresentação, galeria, fidelização, vales e vários serviços: o que está ligado e como.
// A dona liga/desliga cada coisa em Definições → Página, fidelização e vales.
const { HttpError, toInt } = require('../lib/validate');
const { config } = require('../config');

const LOYALTY_EVERY = [5, 6, 8, 10, 12];
const VOUCHER_MONTHS = [3, 6, 12, 24];
const UP = 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
const KEYS = ['landing_enabled', 'multi_service_enabled', 'barber_choice_enabled', 'loyalty_enabled', 'loyalty_every', 'vouchers_enabled', 'voucher_months', 'about_text', 'show_prices', 'ficha_required', 'shared_team'];

async function getExtras(db) {
  const rows = await db.all(`SELECT key, value FROM settings WHERE key IN (${KEYS.map(() => '?').join(',')})`, ...KEYS);
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const pick = (v, list, def) => (list.includes(Number(v)) ? Number(v) : def);
  // Plano básico: página de apresentação, fidelização e vales ficam sempre desligados
  const extra = config.planExtras;
  return {
    plan: extra ? 'extras' : 'basico',
    landing: extra && s.landing_enabled === '1',
    multiService: s.multi_service_enabled !== '0',
    // As clientes veem os preços (lista de serviços, resumo, marcação e emails)? Desligado: só a gestão os vê
    showPrices: s.show_prices !== '0',
    // Primeira marcação online: a cliente tem de preencher antes a ficha de anamnese (desligado por defeito)
    fichaFirstBooking: s.ficha_required === '1',
    stock: config.planStock,
    // A cliente escolhe a cabeleireira? Desligado: o salão atribui sempre ("sem preferência")
    chooseBarber: s.barber_choice_enabled === '1',
    // Uma só conta para a equipa: as cabeleireiras são só "lugares" em paralelo (duas marcações à mesma hora),
    // sem login, agenda nem totais por pessoa. Liga-se para salões em que trabalham todas juntas.
    sharedTeam: s.shared_team === '1',
    loyalty: extra && s.loyalty_enabled === '1',
    loyaltyEvery: pick(s.loyalty_every, LOYALTY_EVERY, 10),
    vouchers: extra && s.vouchers_enabled === '1',
    voucherMonths: pick(s.voucher_months, VOUCHER_MONTHS, 12),
    about: s.about_text || '',
  };
}

async function updateExtras(db, body = {}) {
  const changes = [];
  const bool = (k, key) => {
    if (body[k] === undefined) return;
    if (typeof body[k] !== 'boolean') throw new HttpError(400, 'Valor inválido.');
    changes.push([key, body[k] ? '1' : '0']);
  };
  // Fora do plano com extras, só se pode mexer nos vários serviços
  if (!config.planExtras && ['landing', 'loyalty', 'vouchers', 'about', 'loyaltyEvery', 'voucherMonths'].some((k) => body[k] !== undefined && body[k] !== false)) {
    throw new HttpError(403, 'Esta opção não está incluída no plano.');
  }
  bool('landing', 'landing_enabled');
  bool('multiService', 'multi_service_enabled');
  bool('chooseBarber', 'barber_choice_enabled');
  bool('sharedTeam', 'shared_team');
  bool('showPrices', 'show_prices');
  bool('fichaFirstBooking', 'ficha_required');
  bool('loyalty', 'loyalty_enabled');
  bool('vouchers', 'vouchers_enabled');
  if (body.loyaltyEvery !== undefined) {
    const n = toInt(body.loyaltyEvery);
    if (!LOYALTY_EVERY.includes(n)) throw new HttpError(400, 'Número de cortes inválido.');
    changes.push(['loyalty_every', String(n)]);
  }
  if (body.voucherMonths !== undefined) {
    const n = toInt(body.voucherMonths);
    if (!VOUCHER_MONTHS.includes(n)) throw new HttpError(400, 'Validade inválida.');
    changes.push(['voucher_months', String(n)]);
  }
  if (body.about !== undefined) changes.push(['about_text', String(body.about || '').replace(/\r\n/g, '\n').trim().slice(0, 1200)]);
  await db.tx(async (t) => { for (const [k, v] of changes) await t.run(UP, k, v); });
  return getExtras(db);
}

/* ---------- Galeria ---------- */

const MAX_PHOTO_BYTES = 350 * 1024;
const MAX_PHOTOS = 24;

async function listGallery(db) {
  return (await db.all('SELECT id, created_at FROM gallery_photos ORDER BY sort_order, id')).map((r) => ({
    id: r.id, url: `/api/gallery/${r.id}/photo?v=${Date.parse(r.created_at).toString(36)}`,
  }));
}

/** Foto (JPEG já recortado no browser). Verifica os bytes do ficheiro, não o tipo declarado. */
async function addGalleryPhoto(db, image, now) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof image === 'string' ? image : '');
  if (!m) throw new HttpError(400, 'Formato de imagem inválido.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new HttpError(400, 'Formato de imagem inválido.');
  if (buf.length > MAX_PHOTO_BYTES) throw new HttpError(400, 'A foto é demasiado grande.');
  if ((await db.get('SELECT COUNT(*) AS n FROM gallery_photos')).n >= MAX_PHOTOS) throw new HttpError(400, `A galeria tem no máximo ${MAX_PHOTOS} fotos. Apague alguma primeiro.`);
  const order = (await db.get('SELECT COALESCE(MIN(sort_order), 1) - 1 AS n FROM gallery_photos')).n; // as novas aparecem primeiro
  await db.run('INSERT INTO gallery_photos (data, sort_order, created_at) VALUES (?, ?, ?)', m[1], order, now.toISOString());
  return listGallery(db);
}

async function removeGalleryPhoto(db, id) {
  if (!(await db.run('DELETE FROM gallery_photos WHERE id = ?', id)).changes) throw new HttpError(404, 'Foto não encontrada.');
  return listGallery(db);
}

async function getGalleryPhoto(db, id) {
  const r = await db.get('SELECT data FROM gallery_photos WHERE id = ?', id);
  return r ? Buffer.from(r.data, 'base64') : null;
}

module.exports = { getExtras, updateExtras, LOYALTY_EVERY, VOUCHER_MONTHS, listGallery, addGalleryPhoto, removeGalleryPhoto, getGalleryPhoto };
