// Script temporário: contraproposta da cliente (pediu 14h, propuseram 15h, ela propõe 16h). Apagado depois de correr.
const fs = require('fs');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
const R = (file, pairs) => {
  let s = fs.readFileSync(file, 'utf8');
  for (const [a, b] of pairs) {
    if (!s.includes(a)) throw new Error(`${file}: não encontrado:\n${a}`);
    s = s.split(a).join(b);
  }
  fs.writeFileSync(file, s);
};

R('src/db/schema.js', [["const SCHEMA_VERSION = 20;", "const SCHEMA_VERSION = 21;"]]);
R('src/db/index.js', [
  ["  if (!bookingCols2.has('proposed_at'))",
    "  // Hora que a cliente tinha pedido (ou marcada) antes de ela própria a mudar: o salão vê \"pedia 14:00\"\n  if (!bookingCols2.has('counter_from_start_at')) await db.run('ALTER TABLE bookings ADD COLUMN counter_from_start_at TEXT');\n  if (!bookingCols2.has('proposed_at'))"],
]);

R('src/services/bookings.js', [
  // A cliente muda o dia/hora: guarda a hora de antes (a primeira vez), para o salão ver
  ["reminder_sent_at = NULL, proposed_start_at = NULL, proposed_end_at = NULL, proposed_at = NULL,\n       approval = CASE WHEN ? THEN 'pending' ELSE approval END WHERE id = ?\", start.toISOString(), end.toISOString(), barber.id, barber.name, requestMode ? 1 : 0, row.id);",
    "reminder_sent_at = NULL, proposed_start_at = NULL, proposed_end_at = NULL, proposed_at = NULL,\n       counter_from_start_at = CASE WHEN ? THEN COALESCE(counter_from_start_at, ?) ELSE counter_from_start_at END,\n       approval = CASE WHEN ? THEN 'pending' ELSE approval END WHERE id = ?\", start.toISOString(), end.toISOString(), barber.id, barber.name, requestMode ? 1 : 0, row.start_at, requestMode ? 1 : 0, row.id);"],
  // Aceitar (pelo salão ou pela cliente) limpa a marca
  ["await t.run(\"UPDATE bookings SET approval = 'accepted', forced_overlap = ? WHERE id = ?\", warnings.length ? 1 : 0, id);",
    "await t.run(\"UPDATE bookings SET approval = 'accepted', forced_overlap = ?, counter_from_start_at = NULL WHERE id = ?\", warnings.length ? 1 : 0, id);"],
  ["approval = 'accepted',\n       proposed_start_at = NULL, proposed_end_at = NULL, proposed_at = NULL, reminder_sent = 0",
    "approval = 'accepted', counter_from_start_at = NULL,\n       proposed_start_at = NULL, proposed_end_at = NULL, proposed_at = NULL, reminder_sent = 0"],
  // API: o que a cliente pedia antes
  ["    proposal: row.proposed_start_at && row.approval === 'pending' ? proposalView(row) : null,\n  };",
    "    proposal: row.proposed_start_at && row.approval === 'pending' ? proposalView(row) : null,\n    // A cliente mudou ela própria o pedido: a hora que pedia antes\n    counterFrom: row.counter_from_start_at && row.approval === 'pending' ? counterView(row) : null,\n  };"],
  ["/** Mensagem da proposta para enviar à mão",
    "/** A hora que a cliente pedia antes de mudar o pedido. */\nfunction counterView(row) {\n  const s = time.toLocalParts(row.counter_from_start_at);\n  return { date: s.date, time: s.time, dateLabel: time.formatDate(s.date), weekday: time.WEEKDAYS_LONG[s.weekday] };\n}\n\n/** Mensagem da proposta para enviar à mão"],
]);
console.log('ok');
