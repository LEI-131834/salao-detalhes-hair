'use strict';
// Cartão de fidelização: cada visita conta um carimbo; ao fim de (X − 1) carimbos, o corte n.º X é
// grátis. Os carimbos contam-se nas marcações (feitas ou já pagas, sem faltas e sem os próprios cortes
// grátis) do mesma cliente (telemóvel, senão email, senão nome).
const { KEY_SQL } = require('./clients');
const extras = require('./extras');

/** Estado do cartão a partir dos totais. */
function card(every, stamps, used) {
  const need = every - 1;
  const earned = Math.floor(stamps / need);
  const available = Math.max(0, earned - used);
  return { enabled: true, every, need, stamps: available > 0 ? need : stamps % need, available, visits: stamps };
}

const TOTALS_SQL = (nowParam) => `SUM(CASE WHEN status = 'confirmed' AND no_show = 0 AND loyalty_reward = 0 AND (paid_at IS NOT NULL OR end_at <= ${nowParam}) THEN 1 ELSE 0 END) AS stamps,
  SUM(CASE WHEN status = 'confirmed' AND loyalty_reward = 1 THEN 1 ELSE 0 END) AS used`;

/** Cartão de uma cliente (pela chave da ficha). */
async function loyaltyForKey(db, key, now) {
  const s = await extras.getExtras(db);
  if (!s.loyalty) return { enabled: false };
  const r = await db.get(`SELECT ${TOTALS_SQL('?')} FROM bookings WHERE ${KEY_SQL} = ?`, now.toISOString(), key);
  return card(s.loyaltyEvery, (r && r.stamps) || 0, (r && r.used) || 0);
}

/** Cartão da cliente desta marcação. */
async function loyaltyForBooking(db, row, now) {
  const { clientKey } = require('./clients');
  return loyaltyForKey(db, clientKey(row), now);
}

/** Junta às marcações (gestão) se a cliente tem um corte grátis disponível. Uma só consulta. */
async function withLoyalty(db, list, now) {
  const s = await extras.getExtras(db);
  if (!s.loyalty || !list.length) return list;
  const keyOf = (b) => (b.customerPhone ? `p:${b.customerPhone}` : b.customerEmail ? `e:${b.customerEmail.toLowerCase()}` : `n:${b.customerName.trim().toLowerCase()}`);
  const keys = [...new Set(list.map(keyOf))];
  const rows = await db.all(`SELECT ${KEY_SQL} AS k, ${TOTALS_SQL('?')} FROM bookings WHERE ${KEY_SQL} IN (${keys.map(() => '?').join(',')}) GROUP BY k`,
    now.toISOString(), ...keys);
  const byKey = Object.fromEntries(rows.map((r) => [r.k, card(s.loyaltyEvery, r.stamps || 0, r.used || 0)]));
  return list.map((b) => ({ ...b, loyalty: byKey[keyOf(b)] || card(s.loyaltyEvery, 0, 0) }));
}

module.exports = { loyaltyForKey, loyaltyForBooking, withLoyalty, card };
