'use strict';
// Vales de oferta: vendidos/criados no salão, com um código e uma página própria para imprimir
// ou enviar. Usam-se ao cobrar (descontam no saldo) até à data de validade.
const crypto = require('node:crypto');
const { config } = require('../config');
const time = require('../lib/time');
const { HttpError, cleanText } = require('../lib/validate');
const { formatPrice } = require('./bookings');
const extras = require('./extras');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem letras/números que se confundem (0/O, 1/I/L)

function newCode() {
  const pick = (n) => Array.from(crypto.randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join('');
  return `VO-${pick(4)}-${pick(4)}`;
}

const normCode = (code) => String(code || '').trim().toUpperCase().replace(/\s+/g, '');

function parseCents(v) {
  const s = String(v ?? '').trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

function statusOf(v, today) {
  if (v.status === 'void') return 'void';
  if (v.balance_cents <= 0) return 'used';
  if (v.expires_on < today) return 'expired';
  return 'active';
}

const STATUS_LABEL = { active: 'Válido', used: 'Usado', expired: 'Expirado', void: 'Anulado' };

function present(v, now) {
  const st = statusOf(v, time.todayLocal(now));
  const url = `${config.baseUrl}/vale/${v.code}`;
  return {
    id: v.id, code: v.code, valueCents: v.value_cents, valueLabel: formatPrice(v.value_cents),
    balanceCents: v.balance_cents, balanceLabel: formatPrice(v.balance_cents),
    recipient: v.recipient || '', buyer: v.buyer || '', notes: v.notes || '',
    expiresOn: v.expires_on, expiresLabel: time.formatDate(v.expires_on), createdLabel: time.formatDate(time.toLocalParts(v.created_at).date),
    status: st, statusLabel: STATUS_LABEL[st], url, path: `/vale/${v.code}`,
    whatsapp: `https://wa.me/?text=${encodeURIComponent(`Um vale de oferta de ${formatPrice(v.value_cents)} na ${config.shopName}${v.recipient ? ` para ${v.recipient}` : ''}: ${url}`)}`,
  };
}

async function createVoucher(db, body = {}, now) {
  const value = parseCents(body.amount);
  if (!value || value < 100) throw new HttpError(400, 'Indique o valor do vale (ex.: 25).', { fields: { amount: 'Valor inválido.' } });
  const s = await extras.getExtras(db);
  const today = time.todayLocal(now);
  const [y, m, d] = today.split('-').map(Number);
  const exp = new Date(Date.UTC(y, m - 1 + s.voucherMonths, d));
  const expires = exp.toISOString().slice(0, 10);
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    try {
      const info = await db.run(`INSERT INTO vouchers (code, value_cents, balance_cents, recipient, buyer, notes, expires_on, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        code, value, value, cleanText(body.recipient, 60) || null, cleanText(body.buyer, 60) || null, cleanText(body.notes, 200) || null, expires, now.toISOString());
      return present(await db.get('SELECT * FROM vouchers WHERE id = ?', info.lastInsertRowid), now);
    } catch (e) {
      if (!/UNIQUE/i.test(e.message)) throw e; // código repetido (raríssimo): tenta outro
    }
  }
  throw new HttpError(500, 'Não foi possível criar o vale. Tente de novo.');
}

async function listVouchers(db, now) {
  return (await db.all('SELECT * FROM vouchers ORDER BY id DESC LIMIT 300')).map((v) => present(v, now));
}

async function getVoucher(db, code, now) {
  const v = await db.get('SELECT * FROM vouchers WHERE code = ?', normCode(code));
  return v ? present(v, now) : null;
}

async function voidVoucher(db, id, now) {
  if (!(await db.run("UPDATE vouchers SET status = 'void' WHERE id = ?", id)).changes) throw new HttpError(404, 'Vale não encontrado.');
  return present(await db.get('SELECT * FROM vouchers WHERE id = ?', id), now);
}

/** Desconta até `cents` no saldo (dentro de uma transação). Devolve quanto descontou. */
async function redeem(t, code, cents, now) {
  const v = await t.get('SELECT * FROM vouchers WHERE code = ?', normCode(code));
  if (!v) throw new HttpError(400, 'Vale não encontrado. Verifique o código.', { fields: { voucher: 'Código inválido.' } });
  const st = statusOf(v, time.todayLocal(now));
  if (st !== 'active') throw new HttpError(400, `Este vale está ${STATUS_LABEL[st].toLowerCase()}.`, { fields: { voucher: STATUS_LABEL[st] } });
  const use = Math.min(v.balance_cents, cents);
  await t.run('UPDATE vouchers SET balance_cents = balance_cents - ? WHERE id = ? AND balance_cents >= ?', use, v.id, use);
  return { code: v.code, used: use };
}

/** Devolve ao saldo (ao anular um pagamento). */
async function refund(t, code, cents) {
  if (code && cents) await t.run('UPDATE vouchers SET balance_cents = MIN(value_cents, balance_cents + ?) WHERE code = ?', cents, code);
}

module.exports = { createVoucher, listVouchers, getVoucher, voidVoucher, redeem, refund, normCode, present };
