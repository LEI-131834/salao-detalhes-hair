'use strict';
// Stock de produtos do salão (tintas, oxidantes, máscaras...): quantidades, entradas e saídas com histórico
// e aviso quando um produto está a acabar. Cada alteração fica registada (quem, quando e porquê).
const { HttpError, cleanText, toInt } = require('../lib/validate');
const { formatPrice } = require('./bookings');
const { parsePriceToCents } = require('./admin');

const UNITS = ['un', 'tubo', 'caixa', 'frasco', 'ml', 'g', 'kg', 'l'];
const MAX_QTY = 1000000;
// Tipos de movimento: usei / vendi tiram, chegou põe, contei acerta o total contado
const KINDS = { entrada: 'Chegou', uso: 'Usei', venda: 'Vendi', ajuste: 'Contei' };

const isLow = (p) => p.min_quantity > 0 && p.quantity <= p.min_quantity;

function present(p) {
  return {
    id: p.id, name: p.name, unit: p.unit, quantity: p.quantity, minQuantity: p.min_quantity,
    costCents: p.cost_cents, costLabel: p.cost_cents != null ? formatPrice(p.cost_cents) : null,
    low: isLow(p), out: p.quantity <= 0,
  };
}

function validateProduct(body = {}, { creating = false } = {}) {
  const errors = {};
  const name = cleanText(body.name, 80);
  if (name.length < 2) errors.name = 'Nome com pelo menos 2 caracteres.';
  const unit = cleanText(body.unit, 12).toLowerCase() || 'un';
  if (!UNITS.includes(unit)) errors.unit = 'Unidade inválida.';
  const minQuantity = body.minQuantity === undefined || body.minQuantity === '' ? 0 : toInt(body.minQuantity);
  if (minQuantity === null || minQuantity < 0 || minQuantity > MAX_QTY) errors.minQuantity = 'Quantidade mínima inválida (0 ou mais).';
  let quantity = 0;
  if (creating && body.quantity !== undefined && body.quantity !== '') {
    quantity = toInt(body.quantity);
    if (quantity === null || quantity < 0 || quantity > MAX_QTY) errors.quantity = 'Quantidade inválida (0 ou mais).';
  }
  let cost = null;
  if (body.cost !== undefined && body.cost !== null && String(body.cost).trim() !== '') {
    cost = parsePriceToCents(body.cost);
    if (cost === null) errors.cost = 'Custo inválido (ex.: 6,50).';
  }
  if (Object.keys(errors).length) throw new HttpError(400, 'Verifique os campos do produto.', { fields: errors });
  return { name, unit, minQuantity, quantity, cost };
}

async function listProducts(db) {
  const rows = await db.all('SELECT * FROM products WHERE deleted = 0 ORDER BY name COLLATE NOCASE, id');
  const products = rows.map(present);
  const valueCents = rows.reduce((sum, p) => sum + (p.cost_cents != null ? p.cost_cents * p.quantity : 0), 0);
  return { products, summary: { count: products.length, low: products.filter((p) => p.low).length, valueCents, valueLabel: formatPrice(valueCents) } };
}

async function getProduct(db, id) {
  const p = id ? await db.get('SELECT * FROM products WHERE id = ? AND deleted = 0', id) : null;
  if (!p) throw new HttpError(404, 'Produto não encontrado.');
  return p;
}

async function createProduct(db, body, { barberId = null, now = new Date() } = {}) {
  const v = validateProduct(body, { creating: true });
  const dup = await db.get('SELECT id FROM products WHERE deleted = 0 AND lower(name) = lower(?)', v.name);
  if (dup) throw new HttpError(409, 'Já existe um produto com esse nome.');
  const id = await db.tx(async (t) => {
    const r = await t.run('INSERT INTO products (name, unit, quantity, min_quantity, cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      v.name, v.unit, v.quantity, v.minQuantity, v.cost, now.toISOString());
    if (v.quantity > 0) {
      await t.run('INSERT INTO stock_moves (product_id, kind, delta, quantity_after, note, barber_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        r.lastInsertRowid, 'entrada', v.quantity, v.quantity, 'Stock inicial', barberId, now.toISOString());
    }
    return r.lastInsertRowid;
  });
  return present(await getProduct(db, id));
}

async function updateProduct(db, id, body) {
  await getProduct(db, id);
  const v = validateProduct(body);
  const dup = await db.get('SELECT id FROM products WHERE deleted = 0 AND lower(name) = lower(?) AND id <> ?', v.name, id);
  if (dup) throw new HttpError(409, 'Já existe um produto com esse nome.');
  await db.run('UPDATE products SET name = ?, unit = ?, min_quantity = ?, cost_cents = ? WHERE id = ?', v.name, v.unit, v.minQuantity, v.cost, id);
  return present(await getProduct(db, id));
}

/** Apaga o produto da lista (o histórico dos movimentos fica guardado). */
async function deleteProduct(db, id) {
  await getProduct(db, id);
  await db.run('UPDATE products SET deleted = 1 WHERE id = ?', id);
  return { ok: true };
}

/**
 * Regista um movimento. entrada/uso/venda: quantidade a somar/tirar (inteiro, 1 ou mais); ajuste: a quantidade
 * contada (o total certo). Não deixa o stock ficar negativo. Devolve também se o produto ACABOU DE passar
 * para "a acabar" (para avisar uma só vez).
 */
async function addMove(db, id, body = {}, { barberId = null, bookingId = null, now = new Date() } = {}) {
  const kind = typeof body.kind === 'string' ? body.kind : '';
  if (!(kind in KINDS)) throw new HttpError(400, 'Escolha o que aconteceu: usei, chegou, vendi ou contei.');
  const qty = toInt(body.quantity);
  if (qty === null || qty > MAX_QTY || (kind === 'ajuste' ? qty < 0 : qty < 1)) {
    throw new HttpError(400, kind === 'ajuste' ? 'Indique a quantidade contada (0 ou mais).' : 'Indique a quantidade (1 ou mais).', { fields: { quantity: 'Quantidade inválida.' } });
  }
  const note = cleanText(body.note, 140) || null;
  return db.tx(async (t) => {
    const p = await t.get('SELECT * FROM products WHERE id = ? AND deleted = 0', id);
    if (!p) throw new HttpError(404, 'Produto não encontrado.');
    const delta = kind === 'ajuste' ? qty - p.quantity : (kind === 'entrada' ? qty : -qty);
    const after = p.quantity + delta;
    if (after < 0) throw new HttpError(400, `Só há ${p.quantity} ${p.unit} em stock.`, { fields: { quantity: `Só há ${p.quantity}.` } });
    if (after > MAX_QTY) throw new HttpError(400, 'Quantidade demasiado grande.');
    await t.run('UPDATE products SET quantity = ? WHERE id = ?', after, id);
    await t.run('INSERT INTO stock_moves (product_id, kind, delta, quantity_after, note, barber_id, booking_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, kind, delta, after, note, barberId, bookingId, now.toISOString());
    const next = { ...p, quantity: after };
    return { product: present(next), becameLow: isLow(next) && !isLow(p) };
  });
}

/**
 * Produtos usados em cada visita (só os "usei" com marcação), para a ficha da cliente.
 * Devolve { bookingId: [{ id, name, unit, quantity }] }.
 */
async function usedForBookings(db, ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    if (!part.length) continue;
    const rows = await db.all(
      `SELECT m.id, m.booking_id, m.delta, p.name, p.unit, p.id AS product_id FROM stock_moves m JOIN products p ON p.id = m.product_id
       WHERE m.kind = 'uso' AND m.booking_id IN (${part.map(() => '?').join(',')}) ORDER BY m.id`, ...part);
    for (const r of rows) (out[r.booking_id] = out[r.booking_id] || []).push({ id: r.id, productId: r.product_id, name: r.name, unit: r.unit, quantity: -r.delta });
  }
  return out;
}

/** Regista o uso de um produto numa visita: desconta do stock e fica ligado à marcação. */
async function useInBooking(db, bookingId, body = {}, opts = {}) {
  const r = await addMove(db, toInt(body.productId), { kind: 'uso', quantity: body.quantity, note: body.note }, { ...opts, bookingId });
  return r;
}

async function listMoves(db, id, { limit = 40 } = {}) {
  await getProduct(db, id);
  const rows = await db.all(
    `SELECT m.*, b.name AS barber_name FROM stock_moves m LEFT JOIN barbers b ON b.id = m.barber_id
     WHERE m.product_id = ? ORDER BY m.id DESC LIMIT ?`, id, Math.min(Math.max(limit, 1), 200));
  return rows.map((m) => ({
    id: m.id, kind: m.kind, kindLabel: KINDS[m.kind] || m.kind, delta: m.delta, quantityAfter: m.quantity_after,
    note: m.note || '', by: m.barber_name || null, at: m.created_at,
  }));
}

module.exports = { listProducts, createProduct, updateProduct, deleteProduct, addMove, listMoves, usedForBookings, useInBooking, UNITS, KINDS };
