'use strict';
// Relatórios: faturação, caixa, faltas, serviços mais vendidos e comissões por cabeleireira; exportação CSV.
const time = require('../lib/time');
const { HttpError, formatPhone } = require('../lib/validate');
const { formatPrice, PAY_LABELS } = require('./bookings');

function range(from, to) {
  if (!time.isValidDate(from) || !time.isValidDate(to) || to < from || time.diffDays(from, to) > 400) {
    throw new HttpError(400, 'Período inválido.');
  }
  return [time.startOfLocalDay(from).toISOString(), time.startOfLocalDay(time.addDays(to, 1)).toISOString()];
}

/** Estado de uma marcação para o relatório. */
function stateOf(r, nowIso) {
  if (r.status === 'cancelled') return 'cancelled';
  if (r.no_show) return 'no_show';
  // Já pago conta como feito, mesmo que a hora de fim ainda não tenha passado
  if (r.paid_at || r.end_at <= nowIso) return 'done';
  return 'upcoming';
}

/** Valor de uma marcação concluída: o cobrado (se registado) ou o preço. */
const valueOf = (r) => (r.paid_cents != null ? r.paid_cents : r.price_cents);

async function report(db, { from, to, barberId = null, now }) {
  const [a, b] = range(from, to);
  const nowIso = now.toISOString();
  const rows = await db.all('SELECT * FROM bookings WHERE start_at >= ? AND start_at < ? AND (? IS NULL OR barber_id = ?)', a, b, barberId, barberId);
  const barbers = await db.all('SELECT id, name, commission_pct FROM barbers WHERE deleted = 0 OR id IN (SELECT DISTINCT barber_id FROM bookings WHERE start_at >= ? AND start_at < ?) ORDER BY sort_order, id', a, b);

  const empty = () => ({ done: 0, noShows: 0, cancelled: 0, upcoming: 0, revenueCents: 0, receivedCents: 0, tipsCents: 0, unpaid: 0 });
  const add = (acc, r) => {
    const st = stateOf(r, nowIso);
    if (st === 'cancelled') acc.cancelled++;
    else if (st === 'no_show') acc.noShows++;
    else if (st === 'upcoming') acc.upcoming++;
    else {
      acc.done++;
      acc.revenueCents += valueOf(r);
      if (r.paid_at) { acc.receivedCents += r.paid_cents || 0; acc.tipsCents += r.tip_cents || 0; } else acc.unpaid++;
    }
  };
  const total = empty();
  const byMethod = {};
  const byBarber = {};
  const services = {};
  for (const r of rows) {
    add(total, r);
    add((byBarber[r.barber_id] = byBarber[r.barber_id] || empty()), r);
    if (stateOf(r, nowIso) === 'done') {
      const s = (services[r.service_name] = services[r.service_name] || { name: r.service_name, count: 0, revenueCents: 0 });
      s.count++; s.revenueCents += valueOf(r);
      if (r.paid_at) {
        const m = (byMethod[r.pay_method] = byMethod[r.pay_method] || { method: r.pay_method, label: PAY_LABELS[r.pay_method] || r.pay_method, count: 0, cents: 0 });
        m.count++; m.cents += (r.paid_cents || 0) + (r.tip_cents || 0);
      }
    }
  }
  const rate = (x) => (x.done + x.noShows ? Math.round((x.noShows / (x.done + x.noShows)) * 1000) / 10 : 0);
  const money = (x) => ({ ...x, noShowRate: rate(x), revenueLabel: formatPrice(x.revenueCents), receivedLabel: formatPrice(x.receivedCents), tipsLabel: formatPrice(x.tipsCents) });

  return {
    from, to,
    total: money(total),
    byMethod: Object.values(byMethod).map((m) => ({ ...m, centsLabel: formatPrice(m.cents) })).sort((x, y) => y.cents - x.cents),
    // Comissão: % da faturação da cabeleireira (sem gorjetas, que são dele)
    byBarber: barbers.filter((x) => byBarber[x.id]).map((x) => {
      const s = money(byBarber[x.id]);
      const commissionCents = Math.round((s.revenueCents * (x.commission_pct || 0)) / 100);
      return { barberId: x.id, name: x.name, commissionPct: x.commission_pct || 0, commissionCents, commissionLabel: formatPrice(commissionCents), ...s };
    }),
    topServices: Object.values(services).sort((x, y) => y.count - x.count || y.revenueCents - x.revenueCents).slice(0, 10)
      .map((s) => ({ ...s, revenueLabel: formatPrice(s.revenueCents) })),
  };
}

const STATE_LABEL = { done: 'Concluída', no_show: 'Faltou', cancelled: 'Cancelada', upcoming: 'Marcada' };

/** CSV para o Excel (separador ";", vírgula decimal, com BOM para os acentos). */
async function exportCsv(db, { from, to, barberId = null, now }) {
  const [a, b] = range(from, to);
  const nowIso = now.toISOString();
  const rows = await db.all('SELECT * FROM bookings WHERE start_at >= ? AND start_at < ? AND (? IS NULL OR barber_id = ?) ORDER BY start_at', a, b, barberId, barberId);
  const eur = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));
  const cell = (v) => {
    const s = String(v == null ? '' : v);
    // Evita fórmulas (=, +, -, @) ao abrir no Excel
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = ['Data', 'Hora', 'Cabeleireira', 'Cliente', 'Telemóvel', 'Email', 'Serviço', 'Duração (min)', 'Preço (€)', 'Estado', 'Pago', 'Método', 'Valor cobrado (€)', 'Gorjeta (€)', 'Origem'];
  const lines = rows.map((r) => {
    const s = time.toLocalParts(r.start_at);
    const st = stateOf(r, nowIso);
    return [time.formatDate(s.date), s.time, r.barber_name || '', r.customer_name, r.customer_phone ? formatPhone(r.customer_phone) : '', r.customer_email || '',
      r.service_name, r.duration_min, eur(r.price_cents), STATE_LABEL[st], r.paid_at ? 'Sim' : 'Não', r.paid_at ? (PAY_LABELS[r.pay_method] || r.pay_method) : '',
      r.paid_at ? eur(r.paid_cents) : '', r.paid_at ? eur(r.tip_cents || 0) : '', r.source === 'online' ? 'Online' : 'Manual'].map(cell).join(';');
  });
  return `﻿${[header.join(';'), ...lines].join('\r\n')}\r\n`;
}

module.exports = { report, exportCsv };
