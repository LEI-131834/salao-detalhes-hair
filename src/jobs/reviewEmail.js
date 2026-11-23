'use strict';
// Job de pedido de review no Google. Corre a cada minuto (node-cron) e ao arrancar.
//
// Garantias:
// - Idempotente: cada marcação é "reservada" com um UPDATE atómico (0 -> 2) antes do envio,
//   e só passa a 1 depois do envio. Uma marcação nunca recebe dois emails, mesmo com
//   execuções sobrepostas ou vários processos. Se o servidor morrer a meio de um envio,
//   a marcação fica em 2 e não é reenviada (preferimos não enviar a enviar duas vezes).
// - Resistente a reinícios: o estado está na BD; ao voltar, envia os pendentes.
// - Pendentes com mais de REVIEW_MAX_LATE_HOURS (48 h) de atraso são marcados como ignorados.
// - Nunca envia para marcações canceladas, sem email ou com email em opt-out.
const { config } = require('../config');
const reviews = require('../services/reviews');
const clock = require('../lib/clock');
const email = require('../notifiers/email');
const { logNotification } = require('../notifiers/log');
const bookings = require('../services/bookings');
const waProvider = require('../notifiers/waProvider');
const waMessages = require('./whatsappMessages');

const HOUR = 3600e3;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Email curto e pessoal, como se fosse escrito à mão (sem logótipo nem botões grandes): assim o Gmail
 * tende a pô-lo na caixa Principal em vez de "Promoções". signer = nome de quem assina (opcional).
 */
function buildReviewEmail({ name, shopName, reviewUrl, optoutUrl, signer = '' }) {
  const first = String(name).split(' ')[0];
  // Se o nome do salão já começa por quem assina, assina só com ele
  const sign = signer && !shopName.startsWith(signer) ? `${signer}, ${shopName}` : shopName;
  const subject = `Obrigado pela visita, ${first}`;
  const text = [
    `Olá ${first},`,
    '',
    `Obrigado pela sua visita. Esperamos que esteja a gostar do resultado!`,
    '',
    'Se tiver um minuto, deixar uma avaliação no Google ajuda-nos muito:',
    reviewUrl,
    '',
    'Até breve,',
    sign,
    '',
    '--',
    `Não quer receber mais emails destes? ${optoutUrl}`,
  ].join('\n');

  const e = escapeHtml;
  const p = 'margin:0 0 14px;';
  const html = `<!doctype html>
<html lang="pt-PT"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#3b2b2f;">
<p style="${p}">Olá ${e(first)},</p>
<p style="${p}">Obrigado pela sua visita. Esperamos que esteja a gostar do resultado!</p>
<p style="${p}">Se tiver um minuto, deixar uma <a href="${e(reviewUrl)}" style="color:#8a6236;">avaliação no Google</a> ajuda-nos muito.</p>
<p style="${p}">Até breve,<br>${e(sign)}</p>
<p style="margin:24px 0 0;font-size:12px;color:#888;">Não quer receber mais emails destes? <a href="${e(optoutUrl)}" style="color:#888;">Clique aqui</a>.</p>
</body></html>`;
  return { subject, html, text };
}

let running = false;

/**
 * @param {object} deps  { db, now, sendEmail, cfg } — injetáveis para testes.
 * @returns {Promise<{sent:number, failed:number, skippedLate:number, skippedOptout:number, pendingNoUrl?:boolean}>}
 */
async function runReviewJob({ db, now = clock.now(), sendEmail = email.sendEmail, whatsApp = { enabled: waProvider.isConfigured(), send: waProvider.send }, cfg = null, maxAttempts = 3, batchSize = 50 } = {}) {
  const stats = { sent: 0, failed: 0, skippedLate: 0, skippedOptout: 0, skippedAlreadyAsked: 0 };
  if (running) return { ...stats, alreadyRunning: true };
  // Definições do painel (link do Google, email ligado/desligado e atraso); os testes podem passar o seu cfg
  if (!cfg) {
    const s = await reviews.getReviewSettings(db);
    if (!s.emailEnabled) return { ...stats, disabled: true };
    cfg = { ...config, googleReviewUrl: s.url || '', reviewDelayHours: s.delayHours, manualWhatsappReviews: s.whatsappEnabled };
  }
  // Com "Pedir por WhatsApp" ligado, a dona pede à mão (botão na Agenda, pela app do telemóvel, grátis):
  // o pedido de avaliação não sai pelo WhatsApp automático nem gasta mensagens do plano. O email segue igual.
  if (cfg.manualWhatsappReviews) whatsApp = { ...whatsApp, enabled: false };
  running = true;
  try {
    const dueBefore = new Date(now.getTime() - cfg.reviewDelayHours * HOUR).toISOString();
    const tooLate = new Date(now.getTime() - (cfg.reviewDelayHours + cfg.reviewMaxLateHours) * HOUR).toISOString();

    // 1) Marcações cujo envio já devia ter acontecido há mais de 48 h: não enviar.
    stats.skippedLate = (await db.run(`UPDATE bookings SET review_email_sent = -1, review_email_status = 'skipped_late'
       WHERE review_email_sent = 0 AND end_at < ?`, tooLate)).changes;

    if (!cfg.googleReviewUrl) return { ...stats, pendingNoUrl: true };
    // Em produção sem Resend configurado não "gasta" os pedidos (no modo consola ficavam dados como enviados):
    // ficam pendentes até haver email e, entretanto, continuam na lista para pedir por WhatsApp.
    if (cfg.isProduction && sendEmail === email.sendEmail && !email.isConfigured() && !whatsApp.enabled) return { ...stats, pendingNoEmail: true };

    // 2) Candidatos
    const candidates = await db.all(`SELECT * FROM bookings
       WHERE review_email_sent = 0 AND status = 'confirmed'
         AND ((customer_email IS NOT NULL AND customer_email <> '') OR (? = 1 AND customer_phone IS NOT NULL AND customer_phone <> ''))
         AND (approval IS NULL OR approval <> 'pending')
         AND end_at <= ? AND end_at >= ?
       ORDER BY end_at LIMIT ?`, whatsApp.enabled ? 1 : 0, dueBefore, tooLate, batchSize);

    const isOptedOut = (email) => db.get('SELECT 1 AS x FROM email_optouts WHERE email = ?', email);
    // Reserva atómica (0 -> 2): só um processo consegue reservar cada marcação
    const claim = (id) => db.run(
      `UPDATE bookings SET review_email_sent = 2, review_attempts = review_attempts + 1
       WHERE id = ? AND review_email_sent = 0 AND status = 'confirmed'`, id
    );

    for (const b of candidates) {
      if (b.customer_email && await isOptedOut(b.customer_email)) {
        await db.run("UPDATE bookings SET review_email_sent = -1, review_email_status = 'optout' WHERE id = ? AND review_email_sent = 0", b.id);
        stats.skippedOptout++;
        continue;
      }
      // Só se pede avaliação uma vez a cada cliente (no Google cada pessoa só avalia uma vez)
      if (await bookings.alreadyAskedForReview(db, b.id)) {
        await db.run("UPDATE bookings SET review_email_sent = -1, review_email_status = 'already_asked' WHERE id = ? AND review_email_sent = 0", b.id);
        stats.skippedAlreadyAsked++;
        continue;
      }
      if ((await claim(b.id)).changes !== 1) continue; // outro processo já a reservou

      const optoutUrl = `${cfg.baseUrl}/optout?token=${encodeURIComponent(b.optout_token || '')}`;
      const msg = buildReviewEmail({ name: b.customer_name, shopName: cfg.shopName, reviewUrl: cfg.googleReviewUrl, optoutUrl, signer: cfg.ownerName });
      try {
        // WhatsApp automático primeiro (se estiver ligado e a cliente tiver telemóvel); senão, ou se falhar, email
        if (whatsApp.enabled && b.customer_phone) {
          const w = waMessages.build('review', b, { reviewUrl: cfg.googleReviewUrl });
          const r = await whatsApp.send(db, { phone: b.customer_phone, kind: w.template, variables: w.variables, body: w.body, bookingId: b.id });
          if (r && r.status === 'sent') {
            await db.run("UPDATE bookings SET review_email_sent = 1, review_email_sent_at = ?, review_email_status = 'sent_whatsapp' WHERE id = ?", now.toISOString(), b.id);
            stats.sent++;
            continue;
          }
        }
        if (!b.customer_email) throw new Error('WhatsApp não enviado e a cliente não tem email');
        // Sem cabeçalhos de "lista de envio" (o Gmail trata-os como publicidade); o link para deixar de
        // receber está no fim do email. As respostas da cliente vão para o email do salão (REPLY_TO).
        const r = await sendEmail({ to: b.customer_email, ...msg, replyTo: cfg.replyTo || undefined });
        await db.run("UPDATE bookings SET review_email_sent = 1, review_email_sent_at = ?, review_email_status = 'sent' WHERE id = ?",
          now.toISOString(), b.id);
        await logNotification(db, { channel: 'email', kind: 'review_request', bookingId: b.id, recipient: b.customer_email, status: r && r.status === 'console' ? 'console' : 'sent' });
        stats.sent++;
      } catch (e) {
        const attempts = b.review_attempts + 1;
        const giveUp = attempts >= maxAttempts;
        await db.run('UPDATE bookings SET review_email_sent = ?, review_email_status = ? WHERE id = ?',
          giveUp ? -1 : 0, giveUp ? 'failed' : 'retry', b.id);
        await logNotification(db, { channel: 'email', kind: 'review_request', bookingId: b.id, recipient: b.customer_email, status: 'failed', attempts, error: e.message });
        console.error(`[review] Falhou o email da marcação #${b.id} (tentativa ${attempts}/${maxAttempts}): ${e.message}`);
        stats.failed++;
      }
    }
    if (stats.sent || stats.failed || stats.skippedLate || stats.skippedOptout || stats.skippedAlreadyAsked) console.log('[review]', JSON.stringify(stats));
    return stats;
  } finally {
    running = false;
  }
}

module.exports = { runReviewJob, buildReviewEmail };
