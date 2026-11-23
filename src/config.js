'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const presetEnv = new Set(Object.keys(process.env));
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
// Nos testes (node --test) as chaves de envio do .env verdadeiro (YCloud, Twilio, Resend, CallMeBot) são
// ignoradas: com elas os testes mandariam mensagens a sério para os números de teste. Só valem as que o
// próprio teste define antes de carregar a config.
if (process.env.NODE_TEST_CONTEXT) {
  for (const k of Object.keys(process.env)) {
    if (!presetEnv.has(k) && /^(YCLOUD_|TWILIO_|RESEND_|CALLMEBOT_|SHOP_WHATSAPP$)/.test(k)) delete process.env[k];
  }
}

const TZ = 'Europe/Lisbon';
// Tudo o que dependa do fuso do processo passa a usar Lisboa (o código usa sempre o fuso explícito).
process.env.TZ = TZ;

function int(name, def) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) ? v : def;
}

const port = int('PORT', 3000);

const config = {
  TZ,
  env: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port,
  baseUrl: (process.env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  dbFile: process.env.DB_FILE || path.join(__dirname, '..', 'data', 'salao.db'),
  // Base de dados: Turso na nuvem (DATABASE_URL=libsql://…) ou, por defeito, o ficheiro local acima
  dbUrl: process.env.DATABASE_URL || '',
  dbAuthToken: process.env.DATABASE_AUTH_TOKEN || undefined,
  adminPasswordHash: process.env.ADMIN_PASSWORD_HASH || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  sessionHours: int('SESSION_HOURS', 12),
  shopName: (process.env.SHOP_NAME || '').trim().slice(0, 60) || 'Salão Central',
  // Frase curta por baixo do logótipo na página de marcações (opcional)
  shopTagline: (process.env.SHOP_TAGLINE || '').trim().slice(0, 80) || 'Cabelo, cor e cuidado',
  // Plano com extras (página de apresentação com galeria, cartão de fidelização e vales de oferta).
  // No plano básico ficam desligados e escondidos na gestão; PLANO_EXTRAS=1 liga a possibilidade.
  planExtras: process.env.PLANO_EXTRAS === '1',
  // Stock de produtos (extra à parte): fica escondido no plano básico; PLANO_STOCK=1 liga-o.
  planStock: process.env.PLANO_STOCK === '1',
  // Quem assina os emails de avaliação (ex.: "A equipa"); opcional
  ownerName: (process.env.OWNER_NAME || '').trim().slice(0, 40),
  // Para onde vão as respostas das clientes aos emails (ex.: o Gmail do salão), opcional
  replyTo: /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test((process.env.REPLY_TO || '').trim()) ? process.env.REPLY_TO.trim() : '',
  // Contacto mostrado na política de privacidade (email ou telefone do salão), opcional
  shopContact: (process.env.SHOP_CONTACT || '').trim().slice(0, 120),
  // Morada do salão (usada no evento de calendário), opcional
  shopAddress: (process.env.SHOP_ADDRESS || '').trim().slice(0, 200),
  // Conta de Instagram do salão (só o nome, sem @), mostrada no rodapé; opcional
  instagram: (/^@?([A-Za-z0-9._]{1,30})$/.exec((process.env.SHOP_INSTAGRAM || '').trim()) || [])[1] || '',
  ownerWhatsapp: (process.env.SHOP_WHATSAPP || '').replace(/[^\d+]/g, ''),
  callmebotApiKey: process.env.CALLMEBOT_APIKEY || '',
  resendApiKey: process.env.RESEND_API_KEY || '',
  emailFrom: process.env.EMAIL_FROM || 'onboarding@resend.dev',
  // Ignora o valor de exemplo do .env.example
  googleReviewUrl: (process.env.GOOGLE_REVIEW_URL || '').startsWith('https://') && !/COLOQUE_AQUI/i.test(process.env.GOOGLE_REVIEW_URL)
    ? process.env.GOOGLE_REVIEW_URL : '',
  reviewDelayHours: int('REVIEW_DELAY_HOURS', 3),
  reviewMaxLateHours: int('REVIEW_MAX_LATE_HOURS', 48),
  trustProxy: process.env.TRUST_PROXY || '',
  // A correr como função (Netlify/AWS Lambda): sem processos em segundo plano depois da resposta
  serverless: Boolean(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME),
  netlify: Boolean(process.env.NETLIFY),
  // Endereço (não divulgado) da área de gestão. Só letras, números, "-" e "_".
  adminPath: /^\/[A-Za-z0-9_-]{3,64}$/.test(process.env.ADMIN_PATH || '') ? process.env.ADMIN_PATH : '/gestao',
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || '',
  vapidSubject: process.env.VAPID_SUBJECT || '',
  // WhatsApp automático pela Twilio (confirmação, lembrete, avaliação...). Sem estas chaves, tudo segue por email.
  twilio: {
    accountSid: (process.env.TWILIO_ACCOUNT_SID || '').trim(),
    authToken: (process.env.TWILIO_AUTH_TOKEN || '').trim(),
    // Número que envia (ex.: +351912345678) ou o do ambiente de testes da Twilio (whatsapp:+14155238886)
    whatsappFrom: (process.env.TWILIO_WHATSAPP_FROM || '').replace(/\s/g, ''),
    monthlyLimit: Math.max(1, int('TWILIO_WHATSAPP_MONTHLY_LIMIT', 300)),
    // Modelos aprovados pela Meta (Content SID "HX..."): sem eles envia-se texto livre (só serve para testes)
    templates: {
      received: (process.env.TWILIO_TPL_RECEIVED || '').trim(),
      confirmed: (process.env.TWILIO_TPL_CONFIRMED || '').trim(),
      reminder: (process.env.TWILIO_TPL_REMINDER || '').trim(),
      cancelled: (process.env.TWILIO_TPL_CANCELLED || '').trim(),
      proposal: (process.env.TWILIO_TPL_PROPOSAL || '').trim(),
      review: (process.env.TWILIO_TPL_REVIEW || '').trim(),
    },
    // Resposta automática a quem escreve para o número (este número só envia avisos)
    autoReply: (process.env.TWILIO_AUTOREPLY_TEXT || '').trim().slice(0, 600),
  },
  // WhatsApp automático pela YCloud (parceiro oficial da Meta). Por defeito o número fica só na API (sai da app
  // WhatsApp Business); com YCLOUD_COEXISTENCE=1 continua também na app. Tem prioridade sobre a Twilio.
  ycloud: {
    coexistence: process.env.YCLOUD_COEXISTENCE === '1',
    apiKey: (process.env.YCLOUD_API_KEY || '').trim(),
    // Número que envia, em formato internacional (ex.: +351934163341); tem de estar ligado à YCloud
    whatsappFrom: (process.env.YCLOUD_WHATSAPP_FROM || '').replace(/\s/g, ''),
    // Segredo do endereço de webhook (YCloud > Developers > Webhooks): confirma que os avisos vêm da YCloud
    webhookSecret: (process.env.YCLOUD_WEBHOOK_SECRET || '').trim(),
    monthlyLimit: Math.max(1, int('YCLOUD_WHATSAPP_MONTHLY_LIMIT', 300)),
    language: (process.env.YCLOUD_TEMPLATE_LANG || 'pt_PT').trim(),
    // Nomes dos modelos aprovados pela Meta (ex.: marcacao_confirmada); sem eles envia-se texto livre,
    // que só chega dentro das 24 h a seguir a uma mensagem da cliente
    templates: {
      received: (process.env.YCLOUD_TPL_RECEIVED || '').trim(),
      confirmed: (process.env.YCLOUD_TPL_CONFIRMED || '').trim(),
      reminder: (process.env.YCLOUD_TPL_REMINDER || '').trim(),
      cancelled: (process.env.YCLOUD_TPL_CANCELLED || '').trim(),
      proposal: (process.env.YCLOUD_TPL_PROPOSAL || '').trim(),
      review: (process.env.YCLOUD_TPL_REVIEW || '').trim(),
    },
  },
};

// O "subject" VAPID tem de ser mailto: ou https: (a Apple rejeita valores inválidos).
if (!/^(mailto:|https:\/\/)/.test(config.vapidSubject)) {
  config.vapidSubject = config.baseUrl.startsWith('https://') ? config.baseUrl : 'mailto:salao@example.com';
}

// Valor do .env (o link pode depois ser mudado no painel: Definições → Avaliações no Google)
config.envGoogleReviewUrl = config.googleReviewUrl;

if (!config.dbUrl) config.dbUrl = config.dbFile;
config.dbLabel = /^(libsql|https?):/.test(config.dbUrl) ? config.dbUrl.replace(/\?.*$/, '') : config.dbUrl;

const weakSecret = !config.sessionSecret || config.sessionSecret.length < 16;
if (weakSecret) config.sessionSecret = crypto.randomBytes(32).toString('hex');
config.sessionSecretFromEnv = !weakSecret; // a 2FA exige um segredo fixo (cifra a chave do autenticador)

/**
 * Em produção, configurações inseguras impedem o arranque (é melhor não abrir do que abrir
 * vulnerável). Devolve a lista de problemas; vazia = tudo bem.
 */
function productionProblems(cfg = config, rawSecret = process.env.SESSION_SECRET || '', adminHash = cfg.adminPasswordHash) {
  if (!cfg.isProduction) return [];
  const p = [];
  if (rawSecret.length < 32) p.push('SESSION_SECRET tem de ter pelo menos 32 caracteres aleatórios.');
  if (!cfg.baseUrl.startsWith('https://')) p.push('BASE_URL tem de começar por https:// (o site tem de usar HTTPS).');
  if (cfg.serverless && !/^(libsql|https):/.test(cfg.dbUrl)) p.push('Numa função (Netlify) a base de dados tem de ser remota: defina DATABASE_URL=libsql://… (Turso) e DATABASE_AUTH_TOKEN.');
  if (!String(adminHash || '').startsWith('$2')) p.push('ADMIN_PASSWORD_HASH em falta ou inválido (gere com "npm run hash-password").');
  return p;
}

function startupWarnings(log = console, adminHash = config.adminPasswordHash) {
  const w = [];
  if (config.isProduction && !config.trustProxy) w.push('NODE_ENV=production sem TRUST_PROXY: se o site estiver atrás de um proxy/HTTPS (Nginx, Railway, Render), defina TRUST_PROXY=1, senão os limites de pedidos tratam todas as clientes como um só.');
  if (!adminHash) w.push('ADMIN_PASSWORD_HASH não definido: o login da gestão está desativado. Gere um com "npm run hash-password".');
  if (weakSecret) w.push('SESSION_SECRET ausente ou curto (<16 caracteres): a usar um segredo temporário (as sessões perdem-se ao reiniciar).');
  if (!config.callmebotApiKey || !config.ownerWhatsapp) w.push('CALLMEBOT_APIKEY/SHOP_WHATSAPP não definidos: as notificações WhatsApp ao salão são apenas escritas na consola.');
  if (!config.vapidPublicKey || !config.vapidPrivateKey) w.push('VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY não definidos: as notificações da app de gestão estão desativadas. Gere as chaves com "npm run vapid-keys".');
  if (!config.resendApiKey) w.push('RESEND_API_KEY não definido: os emails são apenas escritos na consola.');
  if (!config.googleReviewUrl) w.push('GOOGLE_REVIEW_URL não definido: os emails de pedido de review ficam em espera até o configurar.');
  for (const msg of w) log.warn(`[aviso] ${msg}`);
  return w;
}

module.exports = { config, startupWarnings, productionProblems };
