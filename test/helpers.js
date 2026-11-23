'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { seed } = require('../src/db/seed');
const { localToDate } = require('../src/lib/time');

// Dados fixos só para os testes (independentes dos serviços, cabeleireiras e horário reais do salão).
const TEST_SERVICES = [
  { name: 'Corte', duration_min: 30, price_cents: 1200 },
  { name: 'Barba', duration_min: 20, price_cents: 800 },
  { name: 'Corte + barba', duration_min: 45, price_cents: 1800 },
  { name: 'Acabamento', duration_min: 20, price_cents: 1000 },
];
// Uma só cabeleireira (os testes de várias cabeleireiras criam os seus em cabeleireiras.test.js)
const TEST_BARBERS = [{ name: "Rui", specialty: "Cortes", days_off: "" }];
// Terça a sábado 09:30–19:00, pausa 13:00–14:30; domingo e segunda fechado
const TEST_HOURS = [0, 1, 2, 3, 4, 5, 6].map((weekday) =>
  weekday === 0 || weekday === 1
    ? { weekday, closed: 1, open_time: null, close_time: null, break_start: null, break_end: null }
    : { weekday, closed: 0, open_time: '09:30', close_time: '19:00', break_start: '13:00', break_end: '14:30' }
);

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'salao-testes-'));

/** Ficheiro temporário novo (a BD em memória do libSQL não suporta transações). */
function tempDbFile() {
  return path.join(TMP_DIR, `${crypto.randomBytes(6).toString('hex')}.db`);
}

/** BD com os serviços e horário de teste. */
async function testDb(file = tempDbFile()) {
  const db = await openDb(file);
  await seed(db, { services: TEST_SERVICES, hours: TEST_HOURS, barbers: TEST_BARBERS });
  // Os testes base usam 0 min entre clientes e horas de 15 em 15; há testes próprios para o resto.
  await db.run("UPDATE settings SET value = '0' WHERE key = 'buffer_minutes'");
  await db.run("UPDATE settings SET value = '15' WHERE key = 'slot_step_minutes'");
  // Marcações online confirmadas logo; a aprovação (aceitar/recusar) tem testes próprios
  await db.run("UPDATE settings SET value = '0' WHERE key = 'require_approval'");
  // As clientes escolhem a cabeleireira; o salão que atribui sempre (por defeito) tem testes próprios
  await db.run("UPDATE settings SET value = '1' WHERE key = 'barber_choice_enabled'");
  // Ids dos serviços em memória: assim serviceId()/onlineInput() continuam síncronos nos testes
  db.serviceIds = Object.fromEntries((await db.all('SELECT id, name FROM services')).map((r) => [r.name, r.id]));
  return db;
}

// Não se apaga a pasta temporária à saída: a biblioteca nativa pode ainda ter ficheiros abertos e
// rebentar. As pastas de execuções anteriores (já sem ficheiros abertos) apagam-se no arranque.
for (const d of fs.readdirSync(os.tmpdir())) {
  if (!d.startsWith('salao-testes-') || path.join(os.tmpdir(), d) === TMP_DIR) continue;
  const full = path.join(os.tmpdir(), d);
  try { if (Date.now() - fs.statSync(full).mtimeMs > 10 * 60e3) fs.rmSync(full, { recursive: true, force: true }); } catch { /* em uso */ }
}

/** Data/hora de Lisboa -> Date */
const at = (date, time) => localToDate(date, time);

const serviceId = (db, name) => db.serviceIds[name];

function onlineInput(db, overrides = {}) {
  return {
    serviceId: serviceId(db, 'Corte'),
    date: '2026-10-16', time: '10:00',
    name: 'João Silva', email: 'joao@example.com', phone: '912345678',
    ...overrides,
  };
}

/** Espera que a função (síncrona ou assíncrona) falhe com o estado HTTP indicado. Devolve o erro. */
async function expectHttp(fn, status) {
  try {
    await fn();
  } catch (e) {
    assert.equal(e.status, status, e.message);
    return e;
  }
  return assert.fail(`Esperava erro ${status}`);
}

module.exports = { testDb, tempDbFile, at, serviceId, onlineInput, expectHttp, TEST_SERVICES, TEST_HOURS, TEST_BARBERS };
