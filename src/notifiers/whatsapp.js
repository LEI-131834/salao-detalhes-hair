'use strict';
// Notificação ao salão (às donas) por WhatsApp via CallMeBot (serviço gratuito e NÃO oficial).
// Isolado neste módulo: para migrar para a API oficial do WhatsApp (Cloud API), basta
// reimplementar `sendOwnerWhatsApp(text)` mantendo a mesma assinatura e o mesmo retorno.
const { config } = require('../config');
const time = require('../lib/time');
const { logNotification } = require('./log');
const { formatPhone } = require('../lib/validate');

const API_URL = 'https://api.callmebot.com/whatsapp.php';
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isConfigured(cfg = config) {
  return Boolean(cfg.callmebotApiKey && cfg.ownerWhatsapp);
}

/**
 * Envia uma mensagem ao salão. Nunca lança exceções.
 * @returns {Promise<{status: 'sent'|'failed'|'console', attempts: number, error?: string}>}
 */
async function sendOwnerWhatsApp(text, { fetchImpl = globalThis.fetch, sleep = defaultSleep, attempts = 2, delayMs = 2000, timeoutMs = 10000, cfg = config } = {}) {
  if (!isConfigured(cfg)) {
    console.log(`[WhatsApp - modo consola] Para o salão: ${text}`);
    return { status: 'console', attempts: 0 };
  }
  const phone = cfg.ownerWhatsapp.startsWith('+') ? cfg.ownerWhatsapp : `+${cfg.ownerWhatsapp}`;
  const url = `${API_URL}?phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(cfg.callmebotApiKey)}`;
  let lastError = null;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      const body = await res.text().catch(() => '');
      // O CallMeBot por vezes responde 200 com uma mensagem de erro no corpo.
      if (res.ok && (/queued|message sent/i.test(body) || !/invalid|error|not allowed/i.test(body))) return { status: 'sent', attempts: i };
      lastError = `HTTP ${res.status}: ${body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)}`;
    } catch (e) {
      lastError = e.name === 'TimeoutError' ? 'Tempo de resposta esgotado' : e.message;
    }
    console.warn(`[WhatsApp] Tentativa ${i}/${attempts} falhou: ${lastError}`);
    if (i < attempts) await sleep(delayMs);
  }
  return { status: 'failed', attempts, error: lastError };
}

/** "Nova marcação: João Silva (912 345 678) - Corte + barba com a Inês - sexta 16/10 às 15:30 (60 min)." */
function newBookingMessage(row) {
  const local = time.toLocalParts(row.start_at);
  return `Nova marcação: ${row.customer_name} (${row.customer_phone ? formatPhone(row.customer_phone) : 'sem telefone'}) - ${row.service_name}${row.barber_name ? ` com ${row.barber_name}` : ''} - ` +
    `${time.WEEKDAYS[local.weekday]} ${time.formatDayMonth(local.date)} às ${local.time} (${row.duration_min} min).`;
}

/** Notifica o salão de uma nova marcação online e regista o resultado. Nunca lança. */
async function notifyNewBooking(db, row, opts = {}) {
  try {
    const result = await sendOwnerWhatsApp(newBookingMessage(row), opts);
    if (result.status === 'failed') console.error(`[WhatsApp] Falhou a notificação da marcação #${row.id}: ${result.error}`);
    await logNotification(db, {
      channel: 'whatsapp', kind: 'new_booking', bookingId: row.id, recipient: (opts.cfg || config).ownerWhatsapp || null,
      status: result.status, attempts: result.attempts, error: result.error,
    });
    return result;
  } catch (e) {
    console.error('[WhatsApp] Erro inesperado:', e);
    await logNotification(db, { channel: 'whatsapp', kind: 'new_booking', bookingId: row.id, status: 'failed', error: e.message });
    return { status: 'failed', attempts: 0, error: e.message };
  }
}

/** Aviso de uma alteração feita pela cliente (ex.: "Cancelada pela cliente"). Nunca lança. */
async function notifyBookingChange(db, row, prefix, opts = {}) {
  try {
    const text = newBookingMessage(row).replace(/^Nova marcação/, prefix);
    const result = await sendOwnerWhatsApp(text, opts);
    await logNotification(db, { channel: 'whatsapp', kind: 'client_change', bookingId: row.id, recipient: (opts.cfg || config).ownerWhatsapp || null, status: result.status, attempts: result.attempts, error: result.error });
    return result;
  } catch (e) {
    console.error('[WhatsApp] Erro inesperado:', e);
    return { status: 'failed', attempts: 0, error: e.message };
  }
}

module.exports = { sendOwnerWhatsApp, notifyNewBooking, notifyBookingChange, newBookingMessage, isConfigured };
