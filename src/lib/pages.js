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

/** Área de gestão: o mesmo HTML da página pública, com manifesto próprio e fora dos motores de busca. */
function buildAdminHtml(cfg = config) {
  return fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace('<link rel="manifest" href="/manifest.webmanifest">', `<link rel="manifest" href="${cfg.adminPath}/manifest.webmanifest">`)
    // A parte das clientes começa escondida: assim não aparece por instantes antes de abrir a Gestão
    .replace('<section id="view-book" class="wrap view" aria-label="Marcação">', '<section id="view-book" class="wrap view" aria-label="Marcação" hidden>')
    // O logótipo no topo leva à própria área de gestão (e não à página das clientes)
    .replace('<a class="brand" href="/">', `<a class="brand" href="${cfg.adminPath}">`)
    // O aviso sobre os dados é para as clientes: na Gestão nem aparece por instantes
    .replace('<p class="muted small" id="footer-privacy">', '<p class="muted small" id="footer-privacy" hidden>')
    .replace('<meta name="description"', '<meta name="robots" content="noindex, nofollow">\n  <meta name="admin-page" content="1">\n  <meta name="description"');
}

/** Manifesto da app de gestão (abre diretamente na Gestão). */
function adminManifest(cfg = config) {
  return JSON.stringify({
    name: `${cfg.shopName} — Gestão`, short_name: 'Gestão', lang: 'pt-PT',
    id: cfg.adminPath, start_url: cfg.adminPath, scope: '/', display: 'standalone', orientation: 'portrait',
    background_color: '#fbf3f1', theme_color: '#fbf3f1',
    icons: [
      { src: '/img/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/img/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  });
}

const FONT_DIRS = {
  'playfair-display': path.join(ROOT, 'node_modules/@fontsource/playfair-display/files'),
  jost: path.join(ROOT, 'node_modules/@fontsource/jost/files'),
};

module.exports = { ROOT, PERMISSIONS_POLICY, helmetOptions, buildAdminHtml, adminManifest, FONT_DIRS };
