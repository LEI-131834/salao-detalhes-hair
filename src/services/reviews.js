'use strict';
// Pedidos de avaliação no Google: link, email automático (ligado/desligado e atraso) e WhatsApp.
// Ficam nas definições da BD (a dona muda-os no painel); o .env serve de valor por defeito.
const { config } = require('../config');
const { HttpError, toInt } = require('../lib/validate');
const email = require('../notifiers/email');

const DELAYS = [1, 2, 3, 4, 6, 12, 24];
const UP = 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';

async function readSettings(db) {
  const rows = await db.all("SELECT key, value FROM settings WHERE key IN ('google_review_url', 'review_email_enabled', 'review_delay_hours', 'whatsapp_reviews')");
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

/** Definições efetivas (BD, senão .env). */
async function getReviewSettings(db) {
  const s = await readSettings(db);
  const savedUrl = s.google_review_url;
  const delay = Number(s.review_delay_hours);
  return {
    url: savedUrl !== undefined ? savedUrl : config.envGoogleReviewUrl,
    urlFromEnv: savedUrl === undefined && Boolean(config.envGoogleReviewUrl),
    emailEnabled: s.review_email_enabled !== '0', // ligado por defeito
    delayHours: DELAYS.includes(delay) ? delay : config.reviewDelayHours,
    // Pedir por WhatsApp à mão (botão com a mensagem pronta) está sempre disponível; o pedido nunca sai
    // pelo WhatsApp automático, para não gastar mensagens do plano
    whatsappEnabled: true,
  };
}

/** O link do Google é usado em código síncrono (mensagens de WhatsApp): mantém-se no config, atualizado da BD. */
async function applyToConfig(db) {
  const s = await getReviewSettings(db);
  config.googleReviewUrl = s.url || '';
  return s;
}

function validUrl(v) {
  const url = String(v || '').trim();
  if (!url) return '';
  let u;
  try { u = new URL(url); } catch { u = null; }
  if (!u || u.protocol !== 'https:' || url.length > 500) {
    throw new HttpError(400, 'O link tem de começar por https:// (ex.: https://g.page/r/…/review).', { fields: { url: 'Link inválido.' } });
  }
  return url;
}

async function updateReviewSettings(db, body = {}) {
  const changes = [];
  if (body.url !== undefined) changes.push(['google_review_url', validUrl(body.url)]);
  if (body.emailEnabled !== undefined) {
    if (typeof body.emailEnabled !== 'boolean') throw new HttpError(400, 'Valor inválido.');
    changes.push(['review_email_enabled', body.emailEnabled ? '1' : '0']);
  }
  if (body.delayHours !== undefined) {
    const d = toInt(body.delayHours);
    if (!DELAYS.includes(d)) throw new HttpError(400, `O email pode sair ${DELAYS.join(', ')} horas depois do serviço.`);
    changes.push(['review_delay_hours', String(d)]);
  }
  if (body.whatsappEnabled !== undefined) {
    if (typeof body.whatsappEnabled !== 'boolean') throw new HttpError(400, 'Valor inválido.');
    changes.push(['whatsapp_reviews', body.whatsappEnabled ? '1' : '0']);
  }
  await db.tx(async (t) => { for (const [k, v] of changes) await t.run(UP, k, v); });
  return applyToConfig(db);
}

/** Estado para o painel: se o email está mesmo configurado e quantos pedidos saíram nos últimos 30 dias. */
async function reviewStatus(db, now) {
  const since = new Date(now.getTime() - 30 * 24 * 3600e3).toISOString();
  const sent = (await db.get("SELECT COUNT(*) AS n FROM bookings WHERE review_email_sent = 1 AND review_email_sent_at > ?", since)).n;
  const whatsapp = (await db.get("SELECT COUNT(*) AS n FROM bookings WHERE review_request = 'whatsapp' AND review_request_at > ?", since)).n;
  const waiting = (await db.get("SELECT COUNT(*) AS n FROM bookings WHERE review_email_sent = 0 AND status = 'confirmed' AND customer_email IS NOT NULL AND end_at <= ?", now.toISOString())).n;
  return {
    emailConfigured: email.isConfigured(),
    // Sem domínio verificado no Resend, os emails só chegam à dona da conta Resend
    emailTestMode: email.isConfigured() && /onboarding@resend\.dev/i.test(config.emailFrom),
    last30: { email: sent, whatsapp },
    waiting,
  };
}

module.exports = { getReviewSettings, applyToConfig, updateReviewSettings, reviewStatus, DELAYS };
