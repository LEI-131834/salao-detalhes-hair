'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const { config } = require('./config');
const { HttpError } = require('./lib/validate');
const { DbRateLimitStore } = require('./lib/rateLimitStore');
const publicRoutes = require('./routes/public');
const twilioRoutes = require('./routes/twilio');
const ycloudRoutes = require('./routes/ycloud');
const adminRoutes = require('./routes/admin');
const optoutRoutes = require('./routes/optout');
const legalRoutes = require('./routes/legal');

const extras = require('./services/extras');
const { ROOT, PERMISSIONS_POLICY, helmetOptions, versioned, buildPublicHtml, buildAdminHtml, publicManifest, adminManifest, FONT_DIRS } = require('./lib/pages');

/** Tira os preços de uma resposta JSON (em qualquer nível). */
function stripPrices(v) {
  if (Array.isArray(v)) return v.map(stripPrices);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (k !== 'priceLabel' && k !== 'priceCents') out[k] = stripPrices(x);
    return out;
  }
  return v;
}

function limiter(windowMin, limit, message, extra = {}) {
  return rateLimit({
    windowMs: windowMin * 60e3, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: message }),
    ...extra,
  });
}

/**
 * Proteção CSRF por verificação de origem: pedidos que alteram dados têm de vir do próprio site.
 * (As rotas de gestão exigem ainda um token CSRF por sessão — ver routes/admin.js.)
 */
function originCheck(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.path === '/optout') return next(); // autenticado por token; permite "one-click unsubscribe" das clientes de email
  if (req.path === '/api/twilio/whatsapp') return next(); // vem da Twilio, autenticado pela assinatura
  if (req.path === '/api/ycloud/webhook') return next(); // vem da YCloud, autenticado pela assinatura
  // req.host/req.protocol já consideram X-Forwarded-Host/Proto quando TRUST_PROXY está ativo (túnel, Nginx…)
  const allowed = new Set([new URL(config.baseUrl).origin, `${req.protocol}://${req.host}`, `${req.protocol}://${req.get('host')}`]);
  let origin = req.get('origin');
  if (!origin && req.get('referer')) {
    try { origin = new URL(req.get('referer')).origin; } catch { origin = null; }
  }
  if (!origin || !allowed.has(origin)) {
    console.warn(`[segurança] Pedido ${req.method} ${req.path} rejeitado: origem "${origin || 'ausente'}"`);
    return res.status(403).json({ error: 'Pedido recusado (origem inválida). Recarregue a página e tente de novo.' });
  }
  next();
}

function createApp({ db }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);
  app.locals.db = db;

  app.use(helmet(helmetOptions()));
  // Funcionalidades do browser que o site nunca usa ficam desligadas
  app.use((req, res, next) => {
    res.set('Permissions-Policy', PERMISSIONS_POLICY);
    next();
  });

  // No Netlify o IP verdadeiro da cliente vem neste cabeçalho, definido pela própria Netlify
  // (o X-Forwarded-For pode ser falsificado pela cliente). Usado nos limites de pedidos e nos registos.
  if (config.netlify) {
    app.use((req, res, next) => {
      // Sem o cabeçalho (não devia acontecer), usa o último salto do X-Forwarded-For, que é o acrescentado pela Netlify
      const ip = req.get('x-nf-client-connection-ip') || req.ip || String(req.get('x-forwarded-for') || '').split(',').pop().trim() || '0.0.0.0';
      Object.defineProperty(req, 'ip', { value: ip, configurable: true });
      next();
    });
  }

  // Fotos das cabeleireiras (já recortadas e comprimidas no browser): até 300 KB só nesta rota
  app.use(/^\/api\/admin\/barbers\/\d+\/photo$/, express.json({ limit: '300kb' }));
  app.use('/api/admin/gallery', express.json({ limit: '500kb' }));
  app.use('/api/admin/clients/import', express.json({ limit: '4mb' })); // CSV do Google Contactos
  app.use(/^\/api\/admin\/bookings\/\d+\/photos$/, express.json({ limit: '1300kb' })); // fotos das visitas (base64)
  // Avisos da YCloud: a assinatura é calculada sobre o corpo exato, por isso guarda-se o corpo tal como chegou
  app.use('/api/ycloud', express.json({ limit: '64kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(/^\/api\/admin\/clients\/[^/]+\/consent$/, express.json({ limit: '300kb' })); // assinatura RGPD (PNG em base64)
  app.use('/api/ficha', express.json({ limit: '48kb' })); // ficha de anamnese (muitas respostas em texto)
  app.use(express.json({ limit: '10kb' }));
  app.use(express.urlencoded({ extended: false, limit: '10kb' }));
  app.use(cookieParser());
  app.use(originCheck);

  // Limites de pedidos
  app.use('/api/', limiter(15, 600, 'Demasiados pedidos. Aguarde um pouco e tente de novo.'));
  // Limites sensíveis guardados na BD (valem entre todas as instâncias/funções); o geral fica em memória.
  const dbStore = (name) => ({ store: new DbRateLimitStore(db, name) });
  app.use('/api/bookings', limiter(60, 10, 'Demasiadas marcações a partir desta ligação. Tente mais tarde ou contacte o salão.', {
    ...dbStore('bookings'),
    skip: (req) => req.method !== 'POST',
  }));
  app.use('/api/ficha', limiter(60, 15, 'Demasiados envios a partir desta ligação. Tente mais tarde ou fale com o salão.', { ...dbStore('ficha'), skip: (req) => req.method !== 'POST' }));
  app.use('/api/manage', limiter(15, 60, 'Demasiados pedidos. Aguarde um pouco e tente de novo.', dbStore('manage')));
  app.use('/api/admin/login', limiter(15, 10, 'Demasiadas tentativas de login. Aguarde 15 minutos.', { skipSuccessfulRequests: true, ...dbStore('login') }));
  // Mudar a palavra-passe exige a atual: limitar tentativas para uma sessão roubada não a poder adivinhar
  app.use('/api/admin/2fa', limiter(15, 10, 'Demasiadas tentativas. Aguarde 15 minutos.', { skipSuccessfulRequests: true, ...dbStore('2fa') }));
  app.use('/api/admin/password', limiter(15, 10, 'Demasiadas tentativas. Aguarde 15 minutos.', { skipSuccessfulRequests: true, ...dbStore('password') }));
  // Limite global de tentativas falhadas (todas as origens juntas), contra ataques distribuídos
  app.use('/api/admin/login', limiter(60, 100, 'O login está temporariamente bloqueado por excesso de tentativas falhadas. Tente mais tarde.', {
    skipSuccessfulRequests: true, keyGenerator: () => 'global', ...dbStore('login-global'),
  }));

  // Sem preços para as clientes (Definições): as respostas públicas da API deixam de os levar; a gestão continua a vê-los
  app.use('/api', async (req, res, next) => {
    if (req.path.startsWith('/admin')) return next();
    try { if ((await extras.getExtras(db)).showPrices) return next(); } catch { return next(); }
    const json = res.json.bind(res);
    res.json = (body) => json(stripPrices(body));
    next();
  });

  // Rotas
  app.use('/api/twilio', twilioRoutes);
  app.use('/api/ycloud', ycloudRoutes);
  app.use('/api', publicRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/', optoutRoutes);
  app.use('/', legalRoutes);

  // Tipos de letra servidos localmente (sem pedidos a terceiros, RGPD)
  const fontOpts = { maxAge: '30d', immutable: true };
  for (const [name, dir] of Object.entries(FONT_DIRS)) app.use(`/fonts/${name}`, express.static(dir, fontOpts));
  // Área de gestão: só neste endereço (sem botão na página pública), fora dos motores de busca,
  // e com um manifesto próprio para a app de gestão abrir diretamente na Gestão.
  // Em produção lê o HTML uma vez (no 1.º pedido); em desenvolvimento relê-o, para as alterações aparecerem sem reiniciar.
  // (No Netlify esta página é servida como ficheiro estático — ver scripts/build-netlify.js.)
  let adminHtml = null;
  app.get([config.adminPath, `${config.adminPath}/`], (req, res) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' });
    const html = adminHtml || buildAdminHtml();
    if (config.isProduction) adminHtml = html;
    res.type('html').send(html);
  });
  app.get(`${config.adminPath}/manifest.webmanifest`, (req, res) => {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.type('application/manifest+json').send(adminManifest());
  });
  // O service worker nunca pode ficar em cache, senão as atualizações não chegam aos telemóveis.
  app.get('/sw.js', (req, res) => {
    res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
    // Com `root`, só o nome do ficheiro conta para a regra dos ficheiros ocultos (o projeto pode estar
    // numa pasta com "." no caminho, ex.: pastas de trabalho temporárias, e aí o sendFile recusava o ficheiro).
    res.sendFile('sw.js', { root: path.join(ROOT, 'public') });
  });
  // Página das clientes com o nome do salão e a pré-visualização do link já no HTML (ver buildPublicHtml)
  let publicHtml = null;
  const sendPublic = (res) => {
    const html = publicHtml || buildPublicHtml();
    if (config.isProduction) publicHtml = html;
    res.type('html').send(html);
  };
  app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').send(publicManifest()));
  app.get(['/', '/index.html'], (req, res) => {
    res.set('Cache-Control', 'no-cache');
    sendPublic(res);
  });
  // Página da marcação da cliente (link do email): a mesma app, que abre a marcação pelo código
  app.get('/marcacao/:token', (req, res) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer' });
    sendPublic(res);
  });
  // Ficha de anamnese capilar (a cliente abre o link que o salão lhe envia)
  app.get(['/ficha', '/ficha/:token'], (req, res) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer' });
    res.type('html').send(versioned(fs.readFileSync(path.join(ROOT, 'public', 'ficha.html'), 'utf8'), ['styles.css', 'ficha.js', 'img/favicon-48.png', 'img/apple-touch-icon.png', 'img/icon-192.png']));
  });
  // Em produção, o JavaScript e o CSS compactados (npm run build) substituem os originais, se existirem
  if (config.isProduction) {
    const dist = path.join(ROOT, 'public', 'dist');
    for (const f of ['app.js', 'ficha.js', 'styles.css']) {
      if (fs.existsSync(path.join(dist, f))) app.get(`/${f}`, (req, res) => res.sendFile(f, { root: dist, maxAge: '1h' }));
    }
  }
  app.use(express.static(path.join(ROOT, 'public'), { maxAge: config.isProduction ? '1h' : 0 }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Recurso não encontrado.' }));

  // Erros
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Pedido demasiado grande.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Pedido mal formado.' });
    console.error(`[erro] ${req.method} ${req.originalUrl}:`, err);
    res.status(500).json({ error: 'Ocorreu um erro inesperado. Tente de novo dentro de momentos.' });
  });

  return app;
}

module.exports = { createApp };
