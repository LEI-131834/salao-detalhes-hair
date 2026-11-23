'use strict';
// Avisos da YCloud (estado das mensagens enviadas). Só aceita pedidos assinados com o segredo do webhook
// (cabeçalho YCloud-Signature, sobre o corpo exato: ver app.js, que guarda req.rawBody).
const express = require('express');
const { config } = require('../config');
const ycloud = require('../notifiers/ycloudWhatsapp');
const clock = require('../lib/clock');

const router = express.Router();

router.post('/webhook', async (req, res) => {
  const secret = config.ycloud.webhookSecret;
  if (!ycloud.isConfigured() || !secret) return res.status(404).type('text/plain').send('Não configurado.');
  const ok = ycloud.validSignature({ secret, rawBody: req.rawBody, header: req.get('ycloud-signature') });
  if (!ok) {
    console.warn(`[segurança] Pedido ao webhook da YCloud com assinatura inválida a partir de ${req.ip}`);
    return res.status(401).type('text/plain').send('Assinatura inválida.');
  }
  const event = req.body;
  if (!event || typeof event.id !== 'string' || typeof event.type !== 'string') return res.sendStatus(400);
  try {
    await ycloud.handleEvent(req.app.locals.db, event, { now: clock.now() });
    return res.sendStatus(204);
  } catch (e) {
    console.error('[whatsapp] Erro ao tratar o aviso da YCloud:', e.message);
    return res.sendStatus(503); // a YCloud volta a tentar
  }
});

module.exports = router;
