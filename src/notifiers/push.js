'use strict';
// Notificações da app da gestão (Web Push / VAPID). Funcionam com a app instalada no
// telemóvel, mesmo fechada: Android (Chrome) e iPhone com iOS 16.4+ (app adicionada ao ecrã
// principal pelo Safari). Requer HTTPS em produção (localhost serve para testes).
const webpushLib = require('web-push');
const { config } = require('../config');
const time = require('../lib/time');
const { HttpError, cleanText, formatPhone } = require('../lib/validate');
const { logNotification } = require('./log');

function isConfigured(cfg = config) {
  return Boolean(cfg.vapidPublicKey && cfg.vapidPrivateKey);
}

/* ---------- Subscrições (um registo por dispositivo) ---------- */

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

// Serviços de push dos browsers (Chrome/Android, Safari/iOS, Firefox, Edge)
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

function isAllowedPushHost(hostname) {
  return PUSH_HOSTS.some((re) => re.test(String(hostname).toLowerCase()));
}

/** Valida o objeto PushSubscription enviado pelo browser. */
function validateSubscription(body = {}) {
  const sub = body.subscription || {};
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint : '';
  const keys = sub.keys || {};
  let url;
  try { url = new URL(endpoint); } catch { url = null; }
  if (!url || url.protocol !== 'https:' || endpoint.length > 1000) throw new HttpError(400, 'Subscrição inválida (endpoint).');
  // Só serviços de push oficiais: impede que o servidor seja usado para fazer pedidos a
  // endereços arbitrários (SSRF) com uma sessão roubada.
  if (!isAllowedPushHost(url.hostname)) throw new HttpError(400, 'Serviço de notificações não suportado.');
  if (typeof keys.p256dh !== 'string' || !B64URL.test(keys.p256dh) || keys.p256dh.length > 200) throw new HttpError(400, 'Subscrição inválida (chave).');
  if (typeof keys.auth !== 'string' || !B64URL.test(keys.auth) || keys.auth.length > 100) throw new HttpError(400, 'Subscrição inválida (auth).');
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth, label: cleanText(body.label, 80) || null };
}

/** barberId: null = telemóvel da dona (recebe todas as marcações); id = telemóvel dessa cabeleireira (só as dele). */
async function saveSubscription(db, body, { barberId = null } = {}) {
  const s = validateSubscription(body);
  await db.run(`INSERT INTO push_subscriptions (endpoint, p256dh, auth, device_label, barber_id) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
                device_label = excluded.device_label, barber_id = excluded.barber_id, failures = 0`, s.endpoint, s.p256dh, s.auth, s.label, barberId);
  return countSubscriptions(db, { barberId });
}

async function removeSubscription(db, endpoint) {
  if (typeof endpoint !== 'string') return false;
  return (await db.run('DELETE FROM push_subscriptions WHERE endpoint = ?', endpoint)).changes > 0;
}

/** Dispositivos de quem pergunta: da dona (barberId null) ou de uma cabeleireira. */
async function countSubscriptions(db, { barberId = null } = {}) {
  return (await db.get(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE ${barberId == null ? 'barber_id IS NULL' : 'barber_id = ?'}`, ...(barberId == null ? [] : [barberId]))).n;
}

/* ---------- Envio ---------- */

/**
 * Envia uma notificação para todos os dispositivos registados. Nunca lança.
 * Subscrições expiradas (404/410) são apagadas; outras falhas ficam registadas.
 * @returns {Promise<{status: 'sent'|'failed'|'console'|'none', sent: number, failed: number, removed: number}>}
 */
/**
 * audience: { booking: barberId } -> dona + essa cabeleireira; { scope: null | barberId } -> só a dona / só essa cabeleireira;
 * vazio -> todos os dispositivos.
 */
async function sendToAll(db, payload, { webpush = webpushLib, cfg = config, kind = 'new_booking', bookingId = null, audience = null } = {}) {
  const result = { status: 'none', sent: 0, failed: 0, removed: 0 };
  if (!isConfigured(cfg)) {
    console.log(`[Push - modo consola] ${payload.title}: ${payload.body}`);
    return { ...result, status: 'console' };
  }
  let subs;
  if (audience && 'booking' in audience) subs = await db.all('SELECT * FROM push_subscriptions WHERE barber_id IS NULL OR barber_id = ?', audience.booking);
  else if (audience && 'scope' in audience) subs = audience.scope == null ? await db.all('SELECT * FROM push_subscriptions WHERE barber_id IS NULL') : await db.all('SELECT * FROM push_subscriptions WHERE barber_id = ?', audience.scope);
  else subs = await db.all('SELECT * FROM push_subscriptions');
  if (!subs.length) return result;

  const options = {
    TTL: 24 * 3600, // se o telemóvel estiver desligado, a notificação espera até 24 h
    urgency: 'high',
    vapidDetails: { subject: cfg.vapidSubject, publicKey: cfg.vapidPublicKey, privateKey: cfg.vapidPrivateKey },
  };
  const body = JSON.stringify(payload);
  const errors = [];

  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, options);
      await db.run('UPDATE push_subscriptions SET last_success_at = ?, failures = 0 WHERE id = ?', new Date().toISOString(), s.id);
      result.sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        // O dispositivo desinstalou a app ou revogou a permissão: deixa de ser usado.
        await db.run('DELETE FROM push_subscriptions WHERE id = ?', s.id);
        result.removed++;
      } else {
        await db.run('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?', s.id);
        result.failed++;
        errors.push(`${e.statusCode || ''} ${e.body || e.message}`.trim().slice(0, 200));
      }
    }
  }));

  result.status = result.sent > 0 ? 'sent' : (result.failed > 0 ? 'failed' : 'none');
  if (result.status !== 'none') {
    await logNotification(db, {
      channel: 'push', kind, bookingId, recipient: `${result.sent + result.failed} dispositivo(s)`,
      status: result.status, attempts: 1, error: errors.length ? errors.join(' | ') : null,
    });
  }
  if (result.failed) console.warn(`[Push] ${result.failed} envio(s) falharam: ${errors.join(' | ')}`);
  return result;
}

function newBookingPayload(row) {
  const local = time.toLocalParts(row.start_at);
  return {
    title: row.approval === 'pending' ? 'Novo pedido de marcação (por aceitar)' : 'Nova marcação',
    body: `${row.customer_name} (${row.customer_phone ? formatPhone(row.customer_phone) : 'sem telefone'}) – ${row.service_name} – ` +
      `${time.WEEKDAYS[local.weekday]} ${time.formatDayMonth(local.date)} às ${local.time} (${row.duration_min} min)`,
    url: `${config.adminPath}?dia=${local.date}`,
    tag: `marcacao-${row.id}`,
  };
}

/** Notifica os telemóveis da dona e da cabeleireira da marcação. Nunca lança. */
async function notifyNewBooking(db, row, opts = {}) {
  try {
    return await sendToAll(db, newBookingPayload(row), { ...opts, bookingId: row.id, audience: row.barber_id ? { booking: row.barber_id } : null });
  } catch (e) {
    console.error('[Push] Erro inesperado:', e);
    return { status: 'failed', sent: 0, failed: 0, removed: 0 };
  }
}

/** Aviso de uma alteração feita pela cliente (dona + cabeleireira da marcação). Nunca lança. */
async function notifyBookingChange(db, row, title, opts = {}) {
  try {
    return await sendToAll(db, { ...newBookingPayload(row), title, tag: `alteracao-${row.id}` },
      { ...opts, kind: 'client_change', bookingId: row.id, audience: row.barber_id ? { booking: row.barber_id } : null });
  } catch (e) {
    console.error('[Push] Erro inesperado:', e);
    return { status: 'failed', sent: 0, failed: 0, removed: 0 };
  }
}

/** Aviso às donas quando um produto está a acabar. Nunca lança. */
async function notifyLowStock(db, product, opts = {}) {
  try {
    return await sendToAll(db, {
      title: product.out ? 'Stock esgotado' : 'Stock a acabar',
      body: `${product.name}: ${product.out ? 'acabou' : `restam ${product.quantity} ${product.unit}`}`,
      url: `${config.adminPath}`,
      tag: `stock-${product.id}`,
    }, { ...opts, kind: 'low_stock', audience: { scope: null } });
  } catch (e) {
    console.error('[Push] Erro inesperado (stock):', e);
    return { status: 'failed', sent: 0, failed: 0, removed: 0 };
  }
}

module.exports = {
  isConfigured, validateSubscription, isAllowedPushHost, saveSubscription, removeSubscription, countSubscriptions,
  sendToAll, newBookingPayload, notifyNewBooking, notifyBookingChange, notifyLowStock,
};
