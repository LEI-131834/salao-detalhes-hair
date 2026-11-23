'use strict';
// Avaliações no Google configuradas no painel: link, email automático (ligado/desligado, atraso) e WhatsApp.
const test = require('node:test');
const assert = require('node:assert/strict');
const { testDb, at, onlineInput, expectHttp } = require('./helpers');
const bookings = require('../src/services/bookings');
const reviews = require('../src/services/reviews');
const { runReviewJob } = require('../src/jobs/reviewEmail');
const { config } = require('../src/config');

const NOW = at('2026-10-12', '08:00');

async function withVisit() {
  const db = await testDb();
  const row = await bookings.createBooking(db, bookings.validatePublicInput({ ...onlineInput(db), consent: true }), { source: 'online', now: NOW });
  return { db, row }; // sexta 16/10, 10:00–10:30
}

const fakeMail = () => { const sent = []; const fn = async (m) => { sent.push(m); return { status: 'sent' }; }; fn.sent = sent; return fn; };

test('o link do painel substitui o do .env e é validado', async () => {
  const db = await testDb();
  await expectHttp(() => reviews.updateReviewSettings(db, { url: 'http://inseguro.pt' }), 400);
  await expectHttp(() => reviews.updateReviewSettings(db, { delayHours: 5 }), 400);
  const s = await reviews.updateReviewSettings(db, { url: ' https://g.page/r/TESTE/review ', delayHours: 6 });
  assert.equal(s.url, 'https://g.page/r/TESTE/review');
  assert.equal(s.delayHours, 6);
  assert.equal(config.googleReviewUrl, 'https://g.page/r/TESTE/review'); // usado nas mensagens de WhatsApp
});

test('email automático usa o link e o atraso do painel', async () => {
  const { db } = await withVisit();
  await reviews.updateReviewSettings(db, { url: 'https://g.page/r/PAINEL/review', delayHours: 2 });
  const mail = fakeMail();
  // 1 h depois do fim: ainda não
  assert.equal((await runReviewJob({ db, now: at('2026-10-16', '11:30'), sendEmail: mail })).sent, 0);
  // 2 h depois do fim: sai, com o link do painel
  assert.equal((await runReviewJob({ db, now: at('2026-10-16', '12:31'), sendEmail: mail })).sent, 1);
  assert.match(mail.sent[0].text, /https:\/\/g\.page\/r\/PAINEL\/review/);
});

test('email automático desligado: nada é enviado e a cliente continua disponível para o WhatsApp', async () => {
  const { db, row } = await withVisit();
  await reviews.updateReviewSettings(db, { url: 'https://g.page/r/PAINEL/review', emailEnabled: false, whatsappEnabled: true });
  const mail = fakeMail();
  const r = await runReviewJob({ db, now: at('2026-10-16', '15:00'), sendEmail: mail });
  assert.equal(r.disabled, true);
  assert.equal(mail.sent.length, 0);
  const pending = await bookings.listPendingReviewRequests(db, at('2026-10-16', '15:00'));
  assert.deepEqual(pending.map((b) => b.id), [row.id]);
  assert.match(decodeURIComponent(pending[0].whatsapp.review), /PAINEL/);
  // Ligar de novo: o email volta a sair
  await reviews.updateReviewSettings(db, { emailEnabled: true });
  assert.equal((await runReviewJob({ db, now: at('2026-10-16', '15:00'), sendEmail: mail })).sent, 1);
});
