'use strict';
// Peças partilhadas entre o servidor Express e a preparação para o Netlify (scripts/build-netlify.js),
// para que os cabeçalhos de segurança e a página de gestão sejam iguais nos dois casos.
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('../config');

const ROOT = path.join(__dirname, '..', '..');
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()';

/** Opções do helmet (CSP e restantes cabeçalhos de segurança). */
function helmetOptions(cfg = config) {
  return {
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:'],
        // Mapa da página de apresentação (Google Maps, só depois de a cliente tocar em "Mostrar mapa")
        'frame-src': ['https://www.google.com'],
        'font-src': ["'self'"],
        'connect-src': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
        'upgrade-insecure-requests': cfg.isProduction ? [] : null,
      },
    },
    strictTransportSecurity: cfg.isProduction ? { maxAge: 31536000, includeSubDomains: true } : false,
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Página pública com o nome do salão já no HTML: o WhatsApp, o Facebook e o Google não correm o JavaScript,
 * por isso o título e a pré-visualização do link (og:*) têm de vir do servidor, com endereços completos.
 */
/**
 * Versão curta do CSS e do JS (hash do conteúdo que é mesmo enviado: public/dist, senão o original).
 * Vai no endereço (styles.css?v=...): a cada publicação o endereço muda e a Cloudflare e os telemóveis
 * vão buscar a versão nova, em vez de mostrarem a antiga que tinham em cache.
 */
function assetVersion(file) {
  for (const p of [path.join(ROOT, 'public', 'dist', file), path.join(ROOT, 'public', file)]) {
    try { return require('node:crypto').createHash('sha1').update(fs.readFileSync(p)).digest('hex').slice(0, 10); } catch { /* tenta o seguinte */ }
  }
  return '';
}

function versioned(html, files) {
  for (const f of files) {
    const v = assetVersion(f);
    if (v) html = html.split(`"/${f}"`).join(`"/${f}?v=${v}"`);
  }
  return html;
}

// Ícones da app (também com versão: ao trocar a imagem, os telemóveis vão buscar a nova)
const ICONS = ['img/favicon-48.png', 'img/icon-192.png', 'img/apple-touch-icon.png'];
const withV = (src) => { const v = assetVersion(src.replace(/^\//, '')); return v ? `${src}?v=${v}` : src; };
const versionIcons = (icons) => icons.map((i) => ({ ...i, src: withV(i.src) }));

function buildPublicHtml(cfg = config) {
  const name = esc(cfg.shopName);
  const desc = esc(cfg.tagline ? `${cfg.tagline}. Marque online: escolha o serviço, o dia e a hora.` : 'Marque online: escolha o serviço, o dia e a hora.');
  return versioned(fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8'), ['styles.css', 'app.js', 'img/logo-mark.svg', 'img/logo-cabelo.jpg', ...ICONS])
    .replace('<title>Marcações · Salão</title>', `<title>Marcações · ${name}</title>`)
    .replace('<meta name="apple-mobile-web-app-title" content="Salão">', `<meta name="apple-mobile-web-app-title" content="${name}">`)
    .replace('<meta property="og:image" content="/img/og.jpg">', [
      '<meta property="og:type" content="website">',
      `<meta property="og:site_name" content="${name}">`,
      `<meta property="og:title" content="${name} · Marcações online">`,
      `<meta property="og:description" content="${desc}">`,
      `<meta property="og:url" content="${esc(cfg.baseUrl)}/">`,
      `<meta property="og:image" content="${esc(cfg.baseUrl)}/img/og.jpg">`,
      '<meta property="og:image:width" content="1200">',
      '<meta property="og:image:height" content="630">',
      '<meta name="twitter:card" content="summary_large_image">',
    ].join('\n  '));
}

/** Área de gestão: o mesmo HTML da página pública, com manifesto próprio e fora dos motores de busca. */
function buildAdminHtml(cfg = config) {
  return buildPublicHtml(cfg)
    .replace('<link rel="manifest" href="/manifest.webmanifest">', `<link rel="manifest" href="${cfg.adminPath}/manifest.webmanifest">`)
    // A parte das clientes começa escondida: assim não aparece por instantes antes de abrir a Gestão
    .replace('<section id="view-book" class="wrap view" aria-label="Marcação">', '<section id="view-book" class="wrap view" aria-label="Marcação" hidden>')
    // O logótipo no topo leva à própria área de gestão (e não à página das clientes)
    .replace('<a class="brand" href="/">', `<a class="brand" href="${cfg.adminPath}">`)
    // O aviso sobre os dados é para as clientes: na Gestão nem aparece por instantes
    .replace('<p class="muted small" id="footer-privacy">', '<p class="muted small" id="footer-privacy" hidden>')
    .replace('<meta name="description"', '<meta name="robots" content="noindex, nofollow">\n  <meta name="admin-page" content="1">\n  <meta name="description"');
}

/** Manifesto da página das clientes (ao adicionar ao ecrã principal), com o nome do salão. */
function publicManifest(cfg = config) {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'manifest.webmanifest'), 'utf8'));
  return JSON.stringify({ ...m, icons: versionIcons(m.icons || []), name: `${cfg.shopName} — Marcações`, short_name: cfg.shopName.length > 12 ? cfg.shopName.split(' ')[0] : cfg.shopName });
}

/** Manifesto da app de gestão (abre diretamente na Gestão). */
function adminManifest(cfg = config) {
  return JSON.stringify({
    name: `${cfg.shopName} — Gestão`, short_name: 'Gestão', lang: 'pt-PT',
    id: cfg.adminPath, start_url: cfg.adminPath, scope: '/', display: 'standalone', orientation: 'portrait',
    background_color: '#eee6d8', theme_color: '#eee6d8',
    icons: versionIcons([
      { src: '/img/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/img/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]),
  });
}

const FONT_DIRS = {
  'playfair-display': path.join(ROOT, 'node_modules/@fontsource/playfair-display/files'),
  jost: path.join(ROOT, 'node_modules/@fontsource/jost/files'),
};

module.exports = { ROOT, PERMISSIONS_POLICY, helmetOptions, versioned, buildPublicHtml, buildAdminHtml, publicManifest, adminManifest, FONT_DIRS };
