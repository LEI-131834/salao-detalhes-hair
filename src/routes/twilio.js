'use strict';
// Quem responde a uma mensagem automática de WhatsApp escreve para um número que só envia avisos:
// a Twilio chama este endereço e a app responde sozinha a dizer como falar com o salão.
// Só aceita pedidos assinados pela Twilio (X-Twilio-Signature).
const express = require('express');
const { config } = require('../config');
const twilio = require('../notifiers/twilioWhatsapp');
const { autoReply } = require('../jobs/whatsappMessages');

const router = express.Router();

const xml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

router.post('/whatsapp', (req, res) => {
  if (!twilio.isConfigured()) return res.status(404).type('text/plain').send('Não configurado.');
  const ok = twilio.validSignature({
    authToken: config.twilio.authToken,
    url: `${config.baseUrl}${req.originalUrl}`,
    params: req.body || {},
    signature: req.get('x-twilio-signature'),
  });
  if (!ok) {
    console.warn(`[segurança] Pedido ao webhook da Twilio com assinatura inválida a partir de ${req.ip}`);
    return res.status(403).type('text/plain').send('Assinatura inválida.');
  }
  res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${xml(autoReply())}</Message></Response>`);
});

module.exports = router;
