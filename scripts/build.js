'use strict';
// Versões compactadas do JavaScript e do CSS para produção (public/dist/), feitas antes de publicar.
// Em produção o servidor envia estas em vez dos originais; sem a pasta dist, usa os originais.
// Uso: npm run build
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'dist');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const files = ['app.js', 'ficha.js', 'styles.css'];
for (const f of files) {
  const src = path.join(ROOT, 'public', f);
  esbuild.buildSync({
    // Sem "bundle": cada ficheiro só é compactado; os url(...) do CSS (/img/..., /fonts/...) ficam como estão
    entryPoints: [src], outfile: path.join(OUT, f), minify: true, bundle: false,
    target: ['es2020', 'safari15'], legalComments: 'none',
  });
  const a = fs.statSync(src).size; const b = fs.statSync(path.join(OUT, f)).size;
  console.log(`${f}: ${Math.round(a / 1024)} KB -> ${Math.round(b / 1024)} KB`);
}
