'use strict';
// Importa as fichas de clientes do Google Contactos (ficheiro "Google CSV") para a base de dados da app.
// Uso:  node scripts/importar-contactos.js <contactos.csv> [caminho-da-base-de-dados.db]
//
// Como exportar: contacts.google.com > selecionar os contactos > Exportar > "Google CSV".
// Quem já é cliente não fica repetida (só se completam os dados que faltam) e nada é apagado.
// Pode correr-se mais do que uma vez com o mesmo ficheiro. Convém parar a app enquanto corre.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { openDb } = require('../src/db');
const { importContacts } = require('../src/services/contactsImport');

(async () => {
  const [csvPath, dbArg] = process.argv.slice(2);
  if (!csvPath) {
    console.error('Uso: node scripts/importar-contactos.js <contactos.csv> [base-de-dados.db]');
    process.exit(1);
  }
  const dbFile = path.resolve(dbArg || process.env.DB_FILE || path.join(__dirname, '..', 'data', 'salao.db'));
  if (!fs.existsSync(csvPath)) { console.error(`Ficheiro não encontrado: ${csvPath}`); process.exit(1); }
  if (!fs.existsSync(dbFile)) { console.error(`Base de dados não encontrada: ${dbFile}`); process.exit(1); }
  const db = await openDb(dbFile);
  try {
    const r = await importContacts(db, fs.readFileSync(csvPath, 'utf8'), new Date());
    console.log(`Base de dados: ${dbFile}`);
    console.log(`Contactos no ficheiro: ${r.total}`);
    console.log(`Fichas novas: ${r.added} | já existiam (dados completados): ${r.updated} | linhas sem nome ignoradas: ${r.skipped} | notas importadas: ${r.notes}`);
  } catch (e) {
    console.error(`Falhou: ${e.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
})();
