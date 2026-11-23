'use strict';
// WhatsApp automático pela YCloud (parceiro oficial da Meta), pela API (ou em coexistência com a app):
// confirmação, lembrete, avaliação, proposta de hora... Mesma regra da Twilio: cada mensagem enviada conta
// para o limite mensal (por defeito 300), as donas são avisadas aos 90% e aos 100%, e passado o limite as
// mensagens seguem por email. Nunca lança: devolve sempre { status }.
const crypto = require('node:crypto');
const { config } = require('../config');
const base = require('./twilioWhatsapp'); // contador do mês, registo e avisos são partilhados

const API = 'https://api.ycloud.com/v2';
const { CHANNEL, monthBounds, logSend, alertOnce, defaultNotify } = base;

function isConfigured(cfg = config) {
  const y = cfg.ycloud;
  return Boolean(y && y.apiKey && y.whatsappFrom);
}

const toAddress = (phone) => `+351${phone}`;

/** Mensagens de WhatsApp enviadas este mês, o limite e quantas faltam. */
async function usage(db, { now = new Date(), cfg = config } = {}) {
  const { ym, from, to } = monthBounds(now);
  const r = await db.get("SELECT COUNT(*) AS n FROM notification_log WHERE channel = ? AND status = 'sent' AND created_at >= ? AND created_at < ?", CHANNEL, from, to);
  const used = r ? r.n : 0;
  const limit = cfg.ycloud ? cfg.ycloud.monthlyLimit : 0;
  return { month: ym, used, limit, left: Math.max(0, limit - used) };
}

/** Corpo do pedido: modelo aprovado (com variáveis, por ordem) ou, sem modelo, texto livre. */
function buildPayload(cfg, { phone, kind, variables, body, externalId }) {
  const y = cfg.ycloud;
  const payload = { from: y.whatsappFrom, to: toAddress(phone), externalId };
  const name = y.templates && y.templates[kind];
  if (name) {
    payload.type = 'template';
    payload.template = {
      name,
      language: { code: y.language || 'pt_PT' },
      ...(variables.length ? { components: [{ type: 'body', parameters: variables.map((v) => ({ type: 'text', text: String(v) })) }] } : {}),
    };
  } else {
    payload.type = 'text';
    payload.text = { body };
  }
  return payload;
}

/**
 * Envia uma mensagem de WhatsApp (mesma assinatura que o notificador da Twilio).
 * kind: received, confirmed, reminder, cancelled, proposal, review; variables: valores {{1}}, {{2}}...
 * Usa o envio síncrono da YCloud, para saber logo se foi aceite.
 * @returns {Promise<{status: 'sent'|'disabled'|'no_phone'|'limit'|'failed', error?: string, id?: string}>}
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
    // O externalId deixa ligar um aviso de falha (webhook) à marcação: "salao-<id da marcação>-<tipo>-<hora>"
    const externalId = `salao-${bookingId || 0}-${kind}-${now.getTime()}`;
    const payload = buildPayload(cfg, { phone, kind, variables, body, externalId });
    let res;
    try {
      res = await fetchImpl(`${API}/whatsapp/messages/sendDirectly`, {
        method: 'POST',
        headers: { 'X-API-Key': cfg.ycloud.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      await logSend(db, now, { kind, bookingId, phone, status: 'failed', error: e.message });
      return { status: 'failed', error: e.message };
    }
    let data = null;
    try { data = await res.json(); } catch { /* sem corpo */ }
    if (!res.ok) {
      const err = data && data.error ? data.error : {};
      const up = err.whatsappApiError && err.whatsappApiError.code ? ` (WhatsApp ${err.whatsappApiError.code})` : '';
      const detail = `${err.code ? `${err.code}: ` : ''}${err.message || `HTTP ${res.status}`}${up}`;
      console.warn(`[whatsapp] A YCloud recusou a mensagem "${kind}" (${detail})`);
      await logSend(db, now, { kind, bookingId, phone, status: 'failed', error: detail });
      return { status: 'failed', error: detail };
    }
    await logSend(db, now, { kind, bookingId, phone, status: 'sent' });
    const after = { ...u, used: u.used + 1 };
    if (after.used >= after.limit) await alertOnce(db, 100, after, notify);
    else if (after.used >= Math.ceil(after.limit * 0.9)) await alertOnce(db, 90, after, notify);
    return { status: 'sent', id: data && data.id };
  } catch (e) {
    console.error('[whatsapp] Erro inesperado:', e);
    return { status: 'failed', error: e.message };
  }
}

/**
 * Valida o cabeçalho YCloud-Signature ("t=<segundos>,s=<hex>"): HMAC-SHA256 de "<t>.<corpo exato>" com o
 * segredo do endereço de webhook. Recusa pedidos com mais de 5 minutos (repetições).
 */
function validSignature({ secret, rawBody, header, nowMs = Date.now() }) {
  if (!secret || !Buffer.isBuffer(rawBody) || typeof header !== 'string') return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const ts = parts.filter(([k]) => k === 't').map(([, v]) => v);
  const sigs = parts.filter(([k]) => k === 's').map(([, v]) => v);
  if (ts.length !== 1 || !/^\d+$/.test(ts[0])) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(ts[0])) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${ts[0]}.`).update(rawBody).digest();
  return sigs.some((s) => /^[a-fA-F0-9]{64}$/.test(s) && crypto.timingSafeEqual(expected, Buffer.from(s, 'hex')));
}

/**
 * Trata um aviso da YCloud. Só interessa `whatsapp.message.updated` com estado "failed" (a Meta aceitou o
 * pedido mas não conseguiu entregar): fica registado e as donas recebem uma notificação para falarem à cliente.
 * Cada evento só conta uma vez (o id do evento é guardado).
 */
async function handleEvent(db, event, { now = new Date(), notify = null } = {}) {
  if (!event || event.type !== 'whatsapp.message.updated') return { handled: false };
  const m = event.whatsappMessage || {};
  if (m.status !== 'failed') return { handled: false };
  const externalId = String(m.externalId || '');
  if (!externalId.startsWith('salao-')) return { handled: false }; // mensagem enviada à mão, não pela app
  const seen = await db.run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', `yc_evt_${String(event.id || '').slice(0, 80)}`, '1');
  if (seen.changes !== 1) return { handled: false, duplicate: true };
  const [, bookingId, kind] = externalId.split('-');
  const phone = String(m.to || '').replace(/^\+351/, '');
  const code = String(m.errorCode || (m.whatsappApiError && m.whatsappApiError.code) || '');
  const detail = `${code ? `${code}: ` : ''}${m.errorMessage || 'Falha na entrega'}`;
  await logSend(db, now, { kind: `${kind || 'whatsapp'}_entrega`, bookingId: Number(bookingId) || null, phone: phone || null, status: 'failed', error: detail });
  const tell = notify || ((d, payload) => require('./push').sendToAll(d, payload, { kind: 'whatsapp_falha', audience: { scope: null } }));
  try {
    await tell(db, {
      title: 'WhatsApp não entregue',
      body: `A mensagem para ${phone || 'uma cliente'} não chegou (${detail}). Fale com ela por SMS ou chamada.`,
      url: config.adminPath, tag: `wa-falha-${bookingId || 0}`,
    });
  } catch (e) {
    console.error('[whatsapp] Não foi possível avisar da falha de entrega:', e.message);
  }
  return { handled: true };
}

module.exports = { isConfigured, send, usage, validSignature, handleEvent, buildPayload, CHANNEL };
