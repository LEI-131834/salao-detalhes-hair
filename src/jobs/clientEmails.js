'use strict';
// Emails à cliente sobre a marcação: confirmação (com o link para cancelar/remarcar), lembrete
// antes da hora e aviso quando o salão cancela. São emails de serviço (não publicidade),
// por isso saem mesmo a quem recusou os pedidos de avaliação.
//
// Cada envio é "reservado" com um UPDATE atómico (0 -> 2) antes de sair e passa a 1 depois:
// nunca sai duas vezes, mesmo com várias execuções ou processos ao mesmo tempo.
const { config } = require('../config');
const clock = require('../lib/clock');
const time = require('../lib/time');
const { HttpError, toInt, formatPhone } = require('../lib/validate');
const email = require('../notifiers/email');
const { logNotification } = require('../notifiers/log');
const { formatPrice } = require('../services/bookings');
const extras = require('../services/extras');
const { links: calendarLinks } = require('../services/calendar');
const waProvider = require('../notifiers/waProvider');
const waMessages = require('./whatsappMessages');

const HOUR = 3600e3;
const REMINDER_HOURS = [2, 3, 6, 12, 24, 48];
const CHANGE_HOURS = [0, 1, 2, 3, 6, 12, 24, 48];
const NO_SHOW_LIMITS = [0, 1, 2, 3, 5];
const UP = 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';

/* ---------- Definições (painel: Definições → Confirmações, lembretes e faltas) ---------- */

async function getMessageSettings(db) {
  const rows = await db.all("SELECT key, value FROM settings WHERE key IN ('confirmation_email_enabled', 'reminder_email_enabled', 'reminder_hours', 'client_change_hours', 'no_show_limit')");
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const num = (v, list, def) => (list.includes(Number(v)) && v !== undefined ? Number(v) : def);
  return {
    confirmationEnabled: s.confirmation_email_enabled !== '0',
    reminderEnabled: s.reminder_email_enabled !== '0',
    reminderHours: num(s.reminder_hours, REMINDER_HOURS, 24),
    clientChangeHours: num(s.client_change_hours, CHANGE_HOURS, 2),
    noShowLimit: num(s.no_show_limit, NO_SHOW_LIMITS, 0),
  };
}

async function updateMessageSettings(db, body = {}) {
  const changes = [];
  const bool = (k, key) => {
    if (body[k] === undefined) return;
    if (typeof body[k] !== 'boolean') throw new HttpError(400, 'Valor inválido.');
    changes.push([key, body[k] ? '1' : '0']);
  };
  const pick = (k, key, list, msg) => {
    if (body[k] === undefined) return;
    const v = toInt(body[k]);
    if (!list.includes(v)) throw new HttpError(400, msg);
    changes.push([key, String(v)]);
  };
  bool('confirmationEnabled', 'confirmation_email_enabled');
  bool('reminderEnabled', 'reminder_email_enabled');
  pick('reminderHours', 'reminder_hours', REMINDER_HOURS, 'Antecedência do lembrete inválida.');
  pick('clientChangeHours', 'client_change_hours', CHANGE_HOURS, 'Prazo para a cliente alterar inválido.');
  pick('noShowLimit', 'no_show_limit', NO_SHOW_LIMITS, 'Número de faltas inválido.');
  await db.tx(async (t) => { for (const [k, v] of changes) await t.run(UP, k, v); });
  return getMessageSettings(db);
}

/* ---------- Textos ---------- */

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const manageUrl = (row, cfg = config) => `${cfg.baseUrl}/marcacao/${row.public_token}`;

function when(row) {
  const s = time.toLocalParts(row.start_at);
  return { day: `${time.WEEKDAYS_LONG[s.weekday]}, ${time.formatLongDate(s.date).replace(/^[^,]*,\s*/, '')}`, hour: s.time, date: s.date };
}

/** A marcação para os emails: sem o preço, se a dona escolheu que as clientes não o veem. */
async function forEmail(db, row) {
  try { return (await extras.getExtras(db)).showPrices ? row : { ...row, hide_price: true }; } catch { return row; }
}

/** Linhas de detalhe da marcação (texto e HTML). */
function details(row) {
  const w = when(row);
  return [
    ['Serviço', `${row.service_name} (${row.duration_min} min)`],
    ...(!row.no_preference && row.barber_name ? [['Cabeleireira', row.barber_name]] : []),
    ['Dia', w.day],
    ['Hora', w.hour],
    ...(row.hide_price ? [] : [['Preço', formatPrice(row.price_cents)]]),
    ...(config.shopAddress ? [['Morada', config.shopAddress]] : []),
  ];
}

/**
 * Email simples, quase só texto (filtros de spam não gostam de HTML pesado, botões, imagens nem de
 * vários links): parágrafos, os dados da marcação e, no máximo, dois links do próprio site.
 * O texto do link é o próprio endereço.
 */
function layout({ title, intro, rows, action, outro, calendar = null }) {
  const e = escapeHtml;
  const calLabel = 'Adicionar ao calendário (Apple, Google e Outlook)';
  const text = [
    intro, '',
    ...rows.map(([k, v]) => `${k}: ${v}`), '',
    ...(action ? [`${action.label}:`, action.url, ''] : []),
    ...(calendar ? [`${calLabel}:`, calendar.apple, ''] : []),
    outro, '', config.shopName,
    ...(config.shopContact ? [formatPhone(config.shopContact)] : []),
  ].join('\n');
  const link = (u) => `<a href="${e(u)}">${e(u)}</a>`;
  const html = `<!doctype html>
<html lang="pt-PT"><head><meta charset="utf-8"><title>${e(title)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#222222;">
<p>${e(intro)}</p>
<p>${rows.map(([k, v]) => `${e(k)}: ${e(v)}`).join('<br>\n')}</p>
${action ? `<p>${e(action.label)}:<br>${link(action.url)}</p>` : ''}
${calendar ? `<p>${e(calLabel)}:<br>${link(calendar.apple)}</p>` : ''}
<p>${e(outro)}</p>
<p>${e(config.shopName)}${config.shopContact ? `<br>${e(formatPhone(config.shopContact))}` : ''}</p>
</body></html>`;
  return { html, text };
}

/** Confirmação logo a seguir a marcar (ou a remarcar / pedido por aceitar). */
function buildConfirmationEmail(row, { changed = false } = {}) {
  const first = String(row.customer_name).split(' ')[0];
  const w = when(row);
  const pending = row.approval === 'pending';
  const subject = pending ? `Pedido de marcação recebido – ${w.day} às ${w.hour}`
    : changed ? `Marcação alterada – ${w.day} às ${w.hour}` : `Marcação confirmada – ${w.day} às ${w.hour}`;
  const intro = pending ? `Olá ${first}! Recebemos o seu pedido de marcação. Vamos ver a nossa disponibilidade e respondemos por email o mais depressa possível. Atenção: ainda não está confirmada.`
    : changed ? `Olá ${first}! A sua marcação foi alterada. Fica assim:` : `Olá ${first}! A sua marcação está confirmada.`;
  const { html, text } = layout({
    title: subject, intro, rows: details(row),
    action: { label: pending ? 'Ver, alterar ou cancelar o pedido' : 'Ver, alterar ou cancelar', url: manageUrl(row) },
    outro: pending ? 'Obrigada pela preferência!' : 'Se não puder vir, altere ou cancele pelo link acima para libertar o horário. Até já!',
    // Só depois de confirmada é que vale a pena guardar no calendário
    calendar: pending ? null : calendarLinks(row),
  });
  return { subject, html, text };
}

function buildReminderEmail(row) {
  const first = String(row.customer_name).split(' ')[0];
  const w = when(row);
  const today = w.date === time.todayLocal(clock.now());
  const subject = `Lembrete: ${today ? 'hoje' : w.day} às ${w.hour} na ${config.shopName}`;
  const { html, text } = layout({
    title: subject, intro: `Olá ${first}! Só para lembrar a sua marcação:`, rows: details(row),
    action: { label: 'Alterar ou cancelar', url: manageUrl(row) },
    outro: 'Se já não puder vir, avise-nos pelo link acima: assim outra pessoa pode ficar com o horário. Obrigado!',
  });
  return { subject, html, text };
}

function buildCancelledEmail(row) {
  const first = String(row.customer_name).split(' ')[0];
  const w = when(row);
  const declined = row.approval === 'declined';
  const subject = declined ? `Pedido de marcação não aceite – ${w.day} às ${w.hour}` : `Marcação cancelada – ${w.day} às ${w.hour}`;
  const { html, text } = layout({
    title: subject,
    intro: declined ? `Olá ${first}! Infelizmente não temos disponibilidade para o dia e a hora que pediu:` : `Olá ${first}! A sua marcação foi cancelada pelo salão:`,
    rows: details(row),
    action: { label: declined ? 'Pedir outro dia ou hora' : 'Marcar outro dia', url: config.baseUrl },
    outro: declined ? 'Pedimos desculpa. Faça um novo pedido para outro dia ou hora e respondemos assim que possível.' : 'Pedimos desculpa pelo incómodo.',
  });
  return { subject, html, text };
}

/** O salão propõe outra hora para o pedido: a cliente aceita ou escolhe outra pelo link. */
function buildProposalEmail(row) {
  const first = String(row.customer_name).split(' ')[0];
  const w = when(row);
  const p = time.toLocalParts(row.proposed_start_at);
  const proposed = `${time.WEEKDAYS_LONG[p.weekday]}, ${time.formatLongDate(p.date).replace(/^[^,]*, /, '')} às ${p.time}`;
  const subject = `Proposta de nova hora – ${time.formatDate(p.date)} às ${p.time}`;
  const { html, text } = layout({
    title: subject,
    intro: `Olá ${first}! Recebemos o seu pedido para ${w.day} às ${w.hour}, mas nessa hora não temos vaga. Podemos ${proposed}?`,
    rows: details(row),
    action: { label: 'Aceitar esta hora ou escolher outra', url: manageUrl(row) },
    outro: 'Só fica confirmada depois de aceitar. Obrigada pela preferência!',
  });
  return { subject, html, text };
}

/* ---------- Envios ---------- */

/** O WhatsApp automático (YCloud ou Twilio): ligado se houver chaves; em testes injeta-se { enabled, send }. */
const defaultWhatsApp = () => ({ enabled: waProvider.isConfigured(), send: waProvider.send });
/** Há por onde avisar a cliente: email, ou WhatsApp automático com telemóvel. */
const canReach = (row, wa) => Boolean(row && (row.customer_email || (wa.enabled && row.customer_phone)));

async function deliver(db, row, kind, msg, sendEmail, wa = null, whatsApp = defaultWhatsApp()) {
  // 1) WhatsApp automático (se estiver configurado e a cliente tiver telemóvel); acabou o limite ou falhou: email
  if (wa && whatsApp.enabled && row.customer_phone) {
    const r = await whatsApp.send(db, { phone: row.customer_phone, kind: wa.template, variables: wa.variables, body: wa.body, bookingId: row.id });
    if (r && r.status === 'sent') return true;
  }
  if (!row.customer_email) return false;
  try {
    const r = await sendEmail({ to: row.customer_email, ...msg, replyTo: config.replyTo || undefined });
    await logNotification(db, { channel: 'email', kind, bookingId: row.id, recipient: row.customer_email, status: r && r.status === 'console' ? 'console' : 'sent' });
    return true;
  } catch (e) {
    console.error(`[email] Falhou "${kind}" da marcação #${row.id}: ${e.message}`);
    await logNotification(db, { channel: 'email', kind, bookingId: row.id, recipient: row.customer_email, status: 'failed', error: e.message });
    return false;
  }
}

/** Confirmação à cliente (uma vez por marcação; ao remarcar ou ao aceitar, sai de novo). Nunca lança. */
async function sendConfirmation(db, row, { changed = false, sendEmail = email.sendEmail, whatsApp = defaultWhatsApp() } = {}) {
  try {
    if (!row || row.status !== 'confirmed' || !canReach(row, whatsApp)) return false;
    if (!(await getMessageSettings(db)).confirmationEnabled) return false;
    const msg = buildConfirmationEmail(await forEmail(db, row), { changed });
    const wa = waMessages.build(row.approval === 'pending' ? 'received' : 'confirmed', row);
    const ok = await deliver(db, row, changed ? 'booking_changed' : 'confirmation', msg, sendEmail, wa, whatsApp);
    if (ok) await db.run('UPDATE bookings SET confirmation_sent = 1 WHERE id = ?', row.id);
    return ok;
  } catch (e) {
    console.error('[email] Erro inesperado na confirmação:', e);
    return false;
  }
}

/** Proposta de nova hora à cliente. Nunca lança. */
async function sendProposal(db, row, { sendEmail = email.sendEmail, whatsApp = defaultWhatsApp() } = {}) {
  try {
    if (!canReach(row, whatsApp) || !row.proposed_start_at) return false;
    return deliver(db, row, 'proposal', buildProposalEmail(await forEmail(db, row)), sendEmail, waMessages.build('proposal', row), whatsApp);
  } catch (e) {
    console.error('[email] Erro inesperado na proposta de hora:', e);
    return false;
  }
}

/** Aviso à cliente quando o salão cancela ou recusa. Nunca lança. */
async function sendCancelled(db, row, { sendEmail = email.sendEmail, whatsApp = defaultWhatsApp() } = {}) {
  try {
    if (!canReach(row, whatsApp)) return false;
    if (row.start_at <= clock.now().toISOString()) return false; // já passou: não faz sentido avisar
    return deliver(db, row, 'cancelled', buildCancelledEmail(await forEmail(db, row)), sendEmail, waMessages.build('cancelled', row), whatsApp);
  } catch (e) {
    console.error('[email] Erro inesperado no aviso de cancelamento:', e);
    return false;
  }
}

let running = false;

/**
 * Lembretes: X horas antes da marcação. Quem marcou já dentro dessa janela não recebe (acabou de
 * receber a confirmação). Pedidos por aceitar e marcações canceladas nunca recebem.
 */
async function runReminderJob({ db, now = clock.now(), sendEmail = email.sendEmail, whatsApp = defaultWhatsApp(), batchSize = 50 } = {}) {
  const stats = { sent: 0, failed: 0, skipped: 0 };
  if (running) return { ...stats, alreadyRunning: true };
  running = true;
  try {
    const s = await getMessageSettings(db);
    if (!s.reminderEnabled) return { ...stats, disabled: true };
    const nowIso = now.toISOString();
    const until = new Date(now.getTime() + s.reminderHours * HOUR).toISOString();
    const candidates = await db.all(`SELECT * FROM bookings
       WHERE reminder_sent = 0 AND status = 'confirmed'
         AND ((customer_email IS NOT NULL AND customer_email <> '') OR (? = 1 AND customer_phone IS NOT NULL AND customer_phone <> ''))
         AND (approval IS NULL OR approval <> 'pending') AND start_at > ? AND start_at <= ?
       ORDER BY start_at LIMIT ?`, whatsApp.enabled ? 1 : 0, nowIso, until, batchSize);
    for (const b of candidates) {
      // Marcou já dentro da janela do lembrete (ex.: hoje para hoje): não precisa de lembrete
      if (Date.parse(b.start_at) - Date.parse(b.created_at) < s.reminderHours * HOUR) {
        await db.run("UPDATE bookings SET reminder_sent = -1 WHERE id = ? AND reminder_sent = 0", b.id);
        stats.skipped++;
        continue;
      }
      if ((await db.run('UPDATE bookings SET reminder_sent = 2 WHERE id = ? AND reminder_sent = 0', b.id)).changes !== 1) continue;
      const ok = await deliver(db, b, 'reminder', buildReminderEmail(await forEmail(db, b)), sendEmail, waMessages.build('reminder', b), whatsApp);
      // Se falhar, não insiste (fica registado no registo de notificações)
      await db.run('UPDATE bookings SET reminder_sent = ?, reminder_sent_at = ? WHERE id = ?', ok ? 1 : -1, ok ? nowIso : null, b.id);
      if (ok) stats.sent++; else stats.failed++;
    }
    if (stats.sent || stats.failed) console.log('[lembretes]', JSON.stringify(stats));
    return stats;
  } finally {
    running = false;
  }
}

module.exports = {
  getMessageSettings, updateMessageSettings, REMINDER_HOURS, CHANGE_HOURS, NO_SHOW_LIMITS,
  buildConfirmationEmail, buildReminderEmail, buildCancelledEmail, buildProposalEmail, manageUrl,
  sendConfirmation, sendCancelled, sendProposal, runReminderJob,
};
