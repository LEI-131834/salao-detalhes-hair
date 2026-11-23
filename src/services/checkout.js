'use strict';
// Cobrar uma marcação com tudo: método, valor, gorjeta, corte grátis da fidelização e vale de oferta.
const { HttpError } = require('../lib/validate');
const bookings = require('./bookings');
const loyalty = require('./loyalty');
const vouchers = require('./vouchers');
const extras = require('./extras');

function parseCents(v, field) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const s = String(v).trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) throw new HttpError(400, 'Valor inválido (ex.: 12,50).', { fields: { [field]: 'Valor inválido.' } });
  return Math.round(Number(s) * 100);
}

/**
 * body: { method, amount?, tip?, useLoyalty?, voucherCode? }
 * - useLoyalty: o corte é grátis (gasta um corte grátis do cartão; valor 0).
 * - voucherCode: desconta o vale (até ao valor); se não chegar, o resto paga-se com `method`.
 */
async function pay(db, id, body = {}, now) {
  await payInner(db, id, body, now);
  await db.run('UPDATE bookings SET owed_cents = 0 WHERE id = ?', id); // pagou: já não deve nada
  return bookings.present(await db.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
}

async function payInner(db, id, body = {}, now) {
  const row = await db.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", id);
  if (!row) throw new HttpError(404, 'Marcação não encontrada.');
  if (row.paid_at) await unpay(db, id); // corrigir um pagamento: começa do zero
  const s = await extras.getExtras(db);
  const tip = parseCents(body.tip, 'tip') || 0;

  if (body.useLoyalty === true) {
    if (!s.loyalty) throw new HttpError(400, 'O cartão de fidelização está desligado.');
    const card = await loyalty.loyaltyForBooking(db, row, now);
    if (!card.available) throw new HttpError(400, 'Esta cliente ainda não tem nenhum corte grátis disponível.');
    await db.run("UPDATE bookings SET paid_at = ?, pay_method = 'fidelizacao', paid_cents = 0, tip_cents = ?, loyalty_reward = 1, no_show = 0 WHERE id = ?", now.toISOString(), tip, id);
    return bookings.present(await db.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
  }

  const due = parseCents(body.amount, 'amount') ?? row.price_cents;
  const code = String(body.voucherCode || '').trim();
  if (code) {
    if (!s.vouchers) throw new HttpError(400, 'Os vales de oferta estão desligados.');
    return db.tx(async (t) => {
      const r = await vouchers.redeem(t, code, due, now);
      const rest = due - r.used;
      if (rest > 0 && !bookings.PAY_METHODS.includes(body.method)) {
        throw new HttpError(400, 'O vale não chega para tudo: escolha como pagou o resto.', { fields: { method: 'Escolha o método.' } });
      }
      await t.run('UPDATE bookings SET paid_at = ?, pay_method = ?, paid_cents = ?, tip_cents = ?, voucher_code = ?, voucher_cents = ?, no_show = 0 WHERE id = ?',
        now.toISOString(), rest > 0 ? body.method : 'vale', due, tip, r.code, r.used, id);
      return bookings.present(await t.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
    });
  }
  return bookings.setPayment(db, id, body, now);
}

/** Anula o pagamento: devolve o saldo ao vale e o corte grátis ao cartão. */
async function unpay(db, id) {
  return db.tx(async (t) => {
    const row = await t.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", id);
    if (!row) throw new HttpError(404, 'Marcação não encontrada.');
    await vouchers.refund(t, row.voucher_code, row.voucher_cents);
    await t.run(`UPDATE bookings SET paid_at = NULL, pay_method = NULL, paid_cents = NULL, tip_cents = 0,
      loyalty_reward = 0, voucher_code = NULL, voucher_cents = NULL WHERE id = ?`, id);
    return bookings.present(await t.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
  });
}

/**
 * "Ficou a dever": a marcação não fica paga (não entra na caixa) mas a cliente fica marcada como devedora.
 * body: { amount? } (por defeito, o preço da marcação). Pagar mais tarde (pay) tira a marca.
 */
async function owe(db, id, body = {}) {
  const row = await db.get("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", id);
  if (!row) throw new HttpError(404, 'Marcação não encontrada.');
  if (row.paid_at) throw new HttpError(400, 'Esta marcação já está paga.');
  const amount = parseCents(body.amount, 'amount') ?? row.price_cents;
  if (!(amount > 0)) throw new HttpError(400, 'Indique quanto ficou a dever.', { fields: { amount: 'Indique o valor.' } });
  await db.run('UPDATE bookings SET owed_cents = ?, no_show = 0 WHERE id = ?', amount, id);
  return bookings.present(await db.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
}

/** Tira a marca "a dever" sem registar pagamento (ex.: foi perdoada ou lançada por engano). */
async function clearOwed(db, id) {
  const r = await db.run("UPDATE bookings SET owed_cents = 0 WHERE id = ? AND status = 'confirmed'", id);
  if (!r.changes) throw new HttpError(404, 'Marcação não encontrada.');
  return bookings.present(await db.get('SELECT * FROM bookings WHERE id = ?', id), { admin: true });
}

module.exports = { pay, unpay, owe, clearOwed };
