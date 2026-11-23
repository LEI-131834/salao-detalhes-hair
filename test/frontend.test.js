'use strict';
// Verificações estáticas do frontend (sem browser): apanham erros que impediriam a página de
// arrancar, como usar $() (um elemento) onde é preciso $$() (lista) ou referir ids inexistentes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

test('app.js: $() devolve um só elemento, nunca é usado como lista', async () => {
  const bad = js.split('\n')
    .map((line, i) => [i + 1, line])
    .filter(([, line]) => /(^|[^$])\$\([^)]*\)\.(forEach|map|filter|some|find)\(/.test(line));
  assert.deepEqual(bad, [], `Use $$() nestas linhas: ${bad.map(([n]) => n).join(', ')}`);
});

test('app.js: todos os ids usados com $("#…") existem no index.html', async () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const used = new Set([...js.matchAll(/\$\$?\(\s*['"`]#([A-Za-z0-9_-]+)(?![\w$-])/g)].map((m) => m[1]));
  const missing = [...used].filter((id) => !ids.has(id));
  assert.deepEqual(missing, [], `ids em falta no HTML: ${missing.join(', ')}`);
});

test('formulários da gestão têm handler de submit (senão recarregam a página sem gravar)', async () => {
  const forms = [...html.matchAll(/<form id="([^"]+)"/g)].map((m) => m[1]);
  for (const id of forms) {
    assert.match(js, new RegExp(`\\$\\('#${id}'\\)\\.addEventListener\\('submit'`), `#${id} sem addEventListener('submit')`);
  }
});

test('app.js e sw.js têm sintaxe válida', async () => {
  for (const f of ['app.js', 'sw.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
    assert.doesNotThrow(() => new Function(src), f);
  }
});

test('confirmações usam a janela da app, não window.confirm (bloqueado em algumas apps/browsers)', async () => {
  assert.doesNotMatch(js, /window\.confirm\(/);
  assert.match(html, /id="confirm-dialog"/);
});

test('index.html: etiquetas de bloco equilibradas (cada <div>/<section>/<form> tem o seu fecho)', async () => {
  for (const tag of ['div', 'section', 'form', 'dialog', 'ul', 'ol', 'nav', 'main', 'header', 'footer']) {
    const open = (html.match(new RegExp(`<${tag}[\\s>]`, 'g')) || []).length;
    const close = (html.match(new RegExp(`</${tag}>`, 'g')) || []).length;
    assert.equal(open, close, `<${tag}>: ${open} aberturas e ${close} fechos`);
  }
});

test('página de gestão: a parte das clientes começa escondida e o logótipo fica na área de gestão', () => {
  const { buildAdminHtml } = require('../src/lib/pages');
  const admin = buildAdminHtml({ adminPath: '/gestao' });
  assert.match(admin, /<section id="view-book"[^>]*\shidden>/);
  assert.match(admin, /<a class="brand" href="\/gestao">/);
  assert.match(admin, /name="admin-page"/);
  // A página pública não muda
  assert.doesNotMatch(html, /<section id="view-book"[^>]*\shidden>/);
});

test('comparador de fotos: o diálogo tem os dois seletores, o retângulo deslizante e o botão na ficha', async () => {
  for (const id of ['compare-dialog', 'cmp-a', 'cmp-b', 'cmp-frame', 'cmp-img-a', 'cmp-img-b', 'cmp-line', 'cmp-close', 'cl-compare']) {
    assert.ok(html.includes(`id="${id}"`), `falta #${id} no index.html`);
  }
  assert.match(html, /id="cmp-frame"[^>]*role="slider"[^>]*tabindex="0"/, 'o retângulo é um slider acessível (teclado)');
});

test('comparador: cada lado tem o seu espaço de miniaturas e o envio de fotos aceita várias de uma vez', async () => {
  assert.ok(html.includes('id="cmp-thumbs-a"') && html.includes('id="cmp-thumbs-b"'), 'miniaturas para escolher a foto da visita');
  assert.match(html, /id="visit-photo-file"[^>]*\bmultiple\b/, 'seleção múltipla ao juntar fotos');
});

test('stock: o painel, os diálogos e o item das Definições existem e o item só aparece com o extra ligado', async () => {
  for (const id of ['panel-stock', 'stock-list', 'stock-new', 'stock-q', 'product-dialog', 'product-form', 'stockmove-dialog', 'stockmove-form', 'stockhist-dialog', 'stockhist-list']) {
    assert.ok(html.includes(`id="${id}"`), `falta #${id} no index.html`);
  }
  assert.match(html, /class="settings-item plan-stock"[^>]*data-open="stock"/, 'item do menu com a classe do extra');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');
  assert.match(css, /body:not\(\.plan-has-stock\) \.plan-stock \{ display: none !important; \}/, 'escondido sem o extra');
});

test('produtos por visita: o diálogo existe e a ficha só o mostra com o stock ligado', async () => {
  for (const id of ['visit-product-dialog', 'vp-form', 'vp-product', 'vp-qty', 'vp-cancel']) assert.ok(html.includes(`id="${id}"`), `falta #${id}`);
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(app, /feature\('stock'\) && visitStarted\(h\) \? productsBox\(h\)/, 'só com o extra ligado e depois de a visita começar');
});
