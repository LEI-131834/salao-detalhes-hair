'use strict';
// WhatsApp automático pela Twilio (API oficial da Meta): confirmação, lembrete, avaliação, proposta de hora...
// Cada mensagem enviada conta para o limite mensal (por defeito 300). Ao chegar a 90% e ao chegar ao
// limite, as donas recebem uma notificação; passado o limite não se envia mais WhatsApp nesse mês e as
// mensagens seguem por email. Nunca lança: devolve sempre { status }.
const crypto = require('node:crypto');
const { config } = require('../config');
const time = require('../lib/time');

/** Regista o envio com a mesma hora que o contador do mês usa. Nunca lança. */
async function logSend(db, now, { kind, bookingId = null, phone = null, status, error = null }) {
  try {
    await db.run('INSERT INTO notification_log (channel, kind, booking_id, recipient, status, attempts, error, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      CHANNEL, kind, bookingId, phone, status, error ? String(error).slice(0, 500) : null, now.toISOString());
  } catch (e) {
    console.error('[whatsapp] Não foi possível registar no notification_log:', e.message);
  }
}

const CHANNEL = 'whatsapp_auto';
const API = 'https://api.twilio.com/2010-04-01/Accounts';

function isConfigured(cfg = config) {
  const t = cfg.twilio;
  return Boolean(t && t.accountSid && t.authToken && t.whatsappFrom);
}

const fromAddress = (cfg) => (cfg.twilio.whatsappFrom.startsWith('whatsapp:') ? cfg.twilio.whatsappFrom : `whatsapp:${cfg.twilio.whatsappFrom}`);
const toAddress = (phone) => `whatsapp:+351${phone}`;

/** O mês de calendário (Lisboa) em que está `now`: "2026-11" e os limites em UTC. */
function monthBounds(now) {
  const ym = time.toLocalParts(now).date.slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { ym, from: time.startOfLocalDay(`${ym}-01`).toISOString(), to: time.startOfLocalDay(next).toISOString() };
}

/** Mensagens de WhatsApp enviadas este mês, o limite e quantas faltam. */
async function usage(db, { now = new Date(), cfg = config } = {}) {
  const { ym, from, to } = monthBounds(now);
  const r = await db.get("SELECT COUNT(*) AS n FROM notification_log WHERE channel = ? AND status = 'sent' AND created_at >= ? AND created_at < ?", CHANNEL, from, to);
  const used = r ? r.n : 0;
  const limit = cfg.twilio ? cfg.twilio.monthlyLimit : 0;
  return { month: ym, used, limit, left: Math.max(0, limit - used) };
}

async function defaultNotify(db, payload) {
  const push = require('./push');
  return push.sendToAll(db, payload, { kind: 'whatsapp_limit', audience: { scope: null } });
}

/** Avisa as donas uma só vez por mês e por nível (90% e 100%). */
async function alertOnce(db, level, u, notify) {
  try {
    const r = await db.run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', `wa_alert_${u.month}_${level}`, '1');
    if (r.changes !== 1) return;
    const full = level === 100;
    await notify(db, {
      title: full ? 'WhatsApp: limite do mês atingido' : 'WhatsApp: perto do limite do mês',
      body: full
        ? `Já foram enviadas ${u.used} de ${u.limit} mensagens este mês. As próximas seguem por email. Para continuar por WhatsApp, peça o upgrade do plano de mensagens.`
        : `Já foram enviadas ${u.used} de ${u.limit} mensagens este mês. Se precisar de mais, peça o upgrade do plano de mensagens.`,
      url: config.adminPath, tag: `wa-limite-${level}`,
    });
  } catch (e) {
    console.error('[whatsapp] Não foi possível avisar do limite:', e.message);
  }
}

/**
 * Envia uma mensagem de WhatsApp.
 * kind: modelo (received, confirmed, reminder, cancelled, proposal, review); variables: valores {{1}}, {{2}}...
 * Com o modelo configurado (TWILIO_TPL_*) usa-se o modelo aprovado pela Meta; sem ele, texto livre (body),
 * que só chega no ambiente de testes (sandbox) ou dentro das 24 h a seguir a uma mensagem da cliente.
 * @returns {Promise<{status: 'sent'|'disabled'|'no_phone'|'limit'|'failed', error?: string}>}
 */
async function send(db, { phone, kind, variables = [], body = '', bookingId = null }, { now = new Date(), cfg = config, fetchImpl = fetch, notify = defaultNotify } = {}) {
  try {
    if (!isConfigured(cfg)) return { status: 'disabled' };
    if (!phone) return { status: 'no_phone' };
    const u = await usage(db, { now, cfg });
    if (u.used >= u.limit) {
      await alertOnce(db, 100, u, notify);
      await logSend(db, now, { kind, bookingId, phone, status: 'limit', error: `Limite mensal (${u.limit}) atingido` });
      return { status: 'limit' };
    }
    const t = cfg.twilio;
    const params = new URLSearchParams({ To: toAddress(phone), From: fromAddress(cfg) });
    const template = t.templates && t.templates[kind];
    if (template) {
      params.set('ContentSid', template);
      params.set('ContentVariables', JSON.stringify(Object.fromEntries(variables.map((v, i) => [String(i + 1), String(v)]))));
    } else {
      params.set('Body', body);
    }
    let res;
    try {
      res = await fetchImpl(`${API}/${encodeURIComponent(t.accountSid)}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params,
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      await logSend(db, now, { kind, bookingId, phone, status: 'failed', error: e.message });
      return { status: 'failed', error: e.message };
    }
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try { const j = await res.json(); detail = `${j.code ? `${j.code}: ` : ''}${j.message || detail}`; } catch { /* sem corpo */ }
      console.warn(`[whatsapp] Twilio recusou a mensagem "${kind}" (${detail})`);
      await logSend(db, now, { kind, bookingId, phone, status: 'failed', error: detail });
      return { status: 'failed', error: detail };
    }
    await logSend(db, now, { kind, bookingId, phone, status: 'sent' });
    const after = { ...u, used: u.used + 1 };
    if (after.used >= after.limit) await alertOnce(db, 100, after, notify);
    else if (after.used >= Math.ceil(after.limit * 0.9)) await alertOnce(db, 90, after, notify);
    return { status: 'sent' };
  } catch (e) {
    console.error('[whatsapp] Erro inesperado:', e);
    return { status: 'failed', error: e.message };
  }
}

/**
 * Valida o cabeçalho X-Twilio-Signature (HMAC-SHA1 do endereço completo + parâmetros ordenados, em base64),
 * para só aceitar pedidos que vêm mesmo da Twilio.
 */
function validSignature({ authToken, url, params = {}, signature }) {
  if (!authToken || typeof signature !== 'string') return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const expected = crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { isConfigured, send, usage, monthBounds, validSignature, logSend, alertOnce, defaultNotify, CHANNEL };
