'use strict';
// Escolhe o fornecedor de WhatsApp automático: a YCloud se estiver configurada, senão a Twilio.
// O resto da app só fala com este ficheiro.
const { config } = require('../config');
const twilio = require('./twilioWhatsapp');
const ycloud = require('./ycloudWhatsapp');

const active = (cfg = config) => (ycloud.isConfigured(cfg) ? ycloud : twilio);

/** 'ycloud' | 'twilio' | null */
const provider = (cfg = config) => (ycloud.isConfigured(cfg) ? 'ycloud' : twilio.isConfigured(cfg) ? 'twilio' : null);

const isConfigured = (cfg = config) => provider(cfg) !== null;

/**
 * Só em coexistência (YCloud com YCLOUD_COEXISTENCE=1) a dona continua a usar a app WhatsApp Business no
 * mesmo número, e os botões de WhatsApp manual mantêm-se. Só pela API, o número deixa de funcionar na app.
 */
const keepsApp = (cfg = config) => provider(cfg) === 'ycloud' && Boolean(cfg.ycloud && cfg.ycloud.coexistence);

const send = (db, msg, opts = {}) => active(opts.cfg || config).send(db, msg, opts);
const usage = (db, opts = {}) => active(opts.cfg || config).usage(db, opts);

module.exports = { isConfigured, provider, keepsApp, send, usage };
