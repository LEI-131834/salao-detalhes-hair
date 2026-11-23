'use strict';
// Popula os serviços, as cabeleireiras e o horário do salão. Pode correr-se várias vezes:
// só insere serviços/cabeleireiras se a tabela estiver vazia e só cria o horário dos dias que ainda não existam.
const { config } = require('../config');
const { openDb } = require('./index');

// Serviços, durações e preços DE EXEMPLO (valores típicos de um salão em Portugal).
// Ajustáveis em Definições → Serviços (editar, desativar, apagar e reordenar).
// [A CONFIRMAR] com o salão: nomes, durações e preços.
const SERVICES = [
  { category: 'Corte', name: 'Corte de senhora', duration_min: 45, price_cents: 1800, description: 'Inclui lavagem e secagem' },
  { category: 'Corte', name: 'Corte + brushing', duration_min: 60, price_cents: 2500, description: 'Corte com brushing liso ou ondulado' },
  { category: 'Corte', name: 'Corte de homem', duration_min: 30, price_cents: 1200, description: 'Com lavagem e acabamento' },
  { category: 'Corte', name: 'Corte de criança (até 12 anos)', duration_min: 30, price_cents: 1000, description: 'Rápido e sem complicações' },
  { category: 'Cor', name: 'Coloração (raiz)', duration_min: 90, price_cents: 3500, description: 'Retoque de raiz com secagem' },
  { category: 'Cor', name: 'Madeixas / balayage', duration_min: 150, price_cents: 6500, description: 'Luzes naturais, com tonalização' },
  { category: 'Tratamentos', name: 'Tratamento / hidratação', duration_min: 45, price_cents: 2000, description: 'Máscara nutritiva e massagem capilar' },
  { category: 'Penteados', name: 'Brushing', duration_min: 30, price_cents: 1200, description: 'Lavagem e brushing' },
  { category: 'Penteados', name: 'Penteado para eventos', duration_min: 60, price_cents: 3000, description: 'Apanhados e penteados para ocasiões especiais' },
];

// Cabeleireiras DE EXEMPLO. days_off: dias da semana em que não trabalham (0=domingo ... 6=sábado).
// Ajustáveis em Definições → Cabeleireiras.
// [A CONFIRMAR] os nomes verdadeiros das duas cabeleireiras.
const BARBERS = [
  { name: 'Cabeleireira 1', specialty: 'Cortes e coloração', days_off: '', is_owner: 1 }, // donas (sócias): as duas veem tudo
  { name: 'Cabeleireira 2', specialty: 'Madeixas, brushing e penteados', days_off: '', is_owner: 1 },
];

// Horário DE EXEMPLO do salão: terça a sexta 09:00–19:30 com pausa 13:00–14:00,
// sábado 09:00–17:00, domingo e segunda fechado.
const WEEKDAY = { open_time: '09:00', close_time: '19:30', break_start: '13:00', break_end: '14:00' };
const OPEN_HOURS = { 2: WEEKDAY, 3: WEEKDAY, 4: WEEKDAY, 5: WEEKDAY, 6: { open_time: '09:00', close_time: '17:00', break_start: null, break_end: null } };
const HOURS = [0, 1, 2, 3, 4, 5, 6].map((weekday) => (OPEN_HOURS[weekday]
  ? { weekday, closed: 0, ...OPEN_HOURS[weekday] }
  : { weekday, closed: 1, open_time: null, close_time: null, break_start: null, break_end: null })
);

async function seed(db, { services = SERVICES, hours = HOURS, barbers = BARBERS } = {}) {
  return db.tx(async (t) => {
    let addedServices = 0;
    if ((await t.get('SELECT COUNT(*) AS n FROM services')).n === 0) {
      for (const [i, s] of services.entries()) {
        await t.run('INSERT INTO services (name, duration_min, price_cents, sort_order, category, description) VALUES (?, ?, ?, ?, ?, ?)',
          s.name, s.duration_min, s.price_cents, i, s.category || '', s.description || '');
      }
      addedServices = services.length;
    }
    let addedBarbers = 0;
    if ((await t.get('SELECT COUNT(*) AS n FROM barbers')).n === 0) {
      for (const [i, b] of barbers.entries()) {
        await t.run('INSERT INTO barbers (name, specialty, days_off, is_owner, sort_order) VALUES (?, ?, ?, ?, ?)', b.name, b.specialty || null, b.days_off || '', b.is_owner ? 1 : 0, i);
      }
      addedBarbers = barbers.length;
    }
    let addedHours = 0;
    for (const h of hours) {
      addedHours += (await t.run(`INSERT OR IGNORE INTO working_hours (weekday, closed, open_time, close_time, break_start, break_end)
                                  VALUES (?, ?, ?, ?, ?, ?)`, h.weekday, h.closed, h.open_time, h.close_time, h.break_start, h.break_end)).changes;
    }
    return { addedServices, addedBarbers, addedHours };
  });
}

if (require.main === module) {
  (async () => {
    const db = await openDb(config.dbUrl, { authToken: config.dbAuthToken });
    const r = await seed(db);
    console.log(`Seed concluído (${config.dbLabel}): ${r.addedServices} serviços, ${r.addedBarbers} cabeleireiras e ${r.addedHours} dias de horário inseridos.`);
    db.close();
  })();
}

module.exports = { seed, SERVICES, BARBERS, HOURS };
