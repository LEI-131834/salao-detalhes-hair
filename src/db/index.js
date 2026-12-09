'use strict';
// Base de dados SQLite. Ficheiro local (servidor próprio e desenvolvimento) com o SQLite que vem
// com o Node (node:sqlite), ou o Turso na nuvem (Netlify) com o cliente HTTP do libSQL. O SQL é o
// mesmo nos dois casos.
//
// API (assíncrona):
//   await db.get(sql, ...args)   -> primeira linha ou undefined
//   await db.all(sql, ...args)   -> array de linhas
//   await db.run(sql, ...args)   -> { changes, lastInsertRowid }
//   await db.tx(async (t) => …)  -> transação de escrita (BEGIN IMMEDIATE); `t` tem a mesma API
const fs = require('node:fs');
const path = require('node:path');

const { SCHEMA_SQL, SCHEMA_VERSION } = require('./schema');

const DEFAULT_SETTINGS = {
  min_notice_minutes: '60',
  max_advance_days: '60',
  slot_step_minutes: '15',
  buffer_minutes: '0', // intervalo entre clientes (ex.: 5 min para limpar a cadeira e preparar o seguinte)
  require_approval: '1', // '1' = as marcações online ficam por aceitar até o salão as aceitar ou recusar
  confirmation_email_enabled: '1', // email à cliente logo depois de marcar, com o link para cancelar/remarcar
  reminder_email_enabled: '1', // lembrete por email antes da marcação
  reminder_hours: '24', // quantas horas antes sai o lembrete
  client_change_hours: '2', // a cliente pode cancelar/remarcar online até X horas antes
  no_show_limit: '0', // bloquear marcações online a quem faltou X vezes (0 = não bloquear)
  landing_enabled: '0', // página de apresentação antes da marcação
  multi_service_enabled: '1', // a cliente pode escolher vários serviços na mesma marcação
  barber_choice_enabled: '0', // a cliente não escolhe a cabeleireira: o salão atribui
  loyalty_enabled: '0', // cartão de fidelização (desligado: o salão liga em Definições)
  loyalty_every: '10', // o corte n.º X é grátis
  vouchers_enabled: '0', // vales de oferta
  voucher_months: '12', // validade dos vales
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isBusy = (e) => /SQLITE_BUSY|database is locked/i.test(`${e && (e.code || '')} ${e && e.message}`);

function toArgs(args) {
  return args.map((a) => (a === undefined ? null : a));
}

function toRow(row, columns) {
  if (!row) return undefined;
  const o = {};
  columns.forEach((c, i) => { o[c] = row[i]; });
  return o;
}

/*
 * Ficheiros locais: SQLite do próprio Node (node:sqlite), e não o módulo nativo do libSQL. Esse
 * módulo rebentava de vez em quando no Windows ao terminar o processo (0xC0000005, na destruição
 * das ligações nativas), mesmo com tudo fechado. O node:sqlite não tem esse problema.
 *
 * Imita a parte do cliente do libSQL que esta app usa: execute({ sql, args }), transaction('write'),
 * executeMultiple(sql) e close(). As chamadas são síncronas por dentro (respondem logo), por isso
 * uma ligação ocupada por outra dá erro logo (busy_timeout = 0) em vez de bloquear o Node, e o
 * Db tenta de novo daí a pouco (ver exec e tx).
 */
function bindValue(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1n : 0n;
  // Os números inteiros vão como INTEGER (como no libSQL); sem isto o node:sqlite grava-os como REAL (1 -> '1.0')
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  if (v instanceof ArrayBuffer) return Buffer.from(v);
  return v;
}

function runStatement(conn, sql, args = []) {
  const st = conn.prepare(sql);
  const params = args.map(bindValue);
  const columns = st.columns().map((c) => c.name);
  if (columns.length) {
    const rows = st.all(...params).map((o) => columns.map((c) => o[c]));
    return { rows, columns, rowsAffected: 0, lastInsertRowid: null };
  }
  const r = st.run(...params);
  return { rows: [], columns: [], rowsAffected: Number(r.changes), lastInsertRowid: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid) };
}

function createLocalClient(file) {
  const { DatabaseSync } = require('node:sqlite');
  const connect = () => {
    const c = new DatabaseSync(file);
    c.exec('PRAGMA busy_timeout = 0; PRAGMA foreign_keys = ON;');
    return c;
  };
  const main = connect();
  main.exec('PRAGMA journal_mode = WAL');
  return {
    async execute({ sql, args }) { return runStatement(main, sql, args); },
    async executeMultiple(sql) { main.exec(sql); },
    // Cada transação tem a sua ligação: o que se faz fora dela não entra nela (nem é desfeito com ela)
    async transaction() {
      const c = connect();
      try {
        c.exec('BEGIN IMMEDIATE');
      } catch (e) {
        c.close();
        throw e;
      }
      return {
        async execute({ sql, args }) { return runStatement(c, sql, args); },
        async commit() { c.exec('COMMIT'); },
        async rollback() { if (c.isTransaction) c.exec('ROLLBACK'); },
        close() { if (c.isOpen) c.close(); },
      };
    },
    close() { if (main.isOpen) main.close(); },
  };
}

class Db {
  constructor(executor, { client = executor, inTx = false } = {}) {
    this.x = executor;
    this.client = client;
    this.inTx = inTx;
    this.chain = Promise.resolve(); // dentro de uma transação, os comandos correm em fila
  }

  async exec(sql, args) {
    if (this.inTx) {
      const p = this.chain.then(() => this.x.execute({ sql, args: toArgs(args) }));
      this.chain = p.catch(() => {});
      return p;
    }
    // Fora de transações, uma escrita pode encontrar a BD ocupada (por uma transação ou outro processo): tentar de novo.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.x.execute({ sql, args: toArgs(args) });
      } catch (e) {
        if (this.inTx || !isBusy(e) || attempt >= 100) throw e;
        await sleep(20 + Math.random() * 30);
      }
    }
  }

  async get(sql, ...args) {
    const r = await this.exec(sql, args);
    return toRow(r.rows[0], r.columns);
  }

  async all(sql, ...args) {
    const r = await this.exec(sql, args);
    return r.rows.map((row) => toRow(row, r.columns));
  }

  async run(sql, ...args) {
    const r = await this.exec(sql, args);
    return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid) };
  }

  async script(sql) {
    return this.client.executeMultiple(sql);
  }

  /**
   * Transação de escrita. Bloqueia outras escritas até terminar (equivale a BEGIN IMMEDIATE),
   * por isso o que se verifica dentro dela continua válido no momento do INSERT.
   * Se outra transação estiver a decorrer, espera e tenta de novo (até ~10 s).
   */
  async tx(fn) {
    if (this.inTx) return fn(this);
    for (let attempt = 0; ; attempt++) {
      let t;
      try {
        t = await this.client.transaction('write');
      } catch (e) {
        if (isBusy(e) && attempt < 300) { await sleep(10 + Math.random() * 40); continue; }
        throw e;
      }
      try {
        const result = await fn(new Db(t, { client: this.client, inTx: true }));
        await t.commit();
        return result;
      } catch (e) {
        try { await t.rollback(); } catch { /* já terminada */ }
        if (isBusy(e) && attempt < 300) { await sleep(10 + Math.random() * 40); continue; }
        throw e;
      } finally {
        t.close();
      }
    }
  }

  close() {
    this.client.close();
  }
}

function isRemote(url) {
  return /^(libsql|https?|wss?):\/\//.test(url);
}

/** Abre a BD: `url` é um ficheiro local (caminho ou file:…) ou um endereço do Turso (libsql://…). */
async function openDb(url, { authToken } = {}) {
  let client;
  if (isRemote(url)) {
    // Cliente só HTTP: não precisa de módulos nativos (adequado às funções do Netlify)
    const { createClient } = require('@libsql/client/web');
    client = createClient({ url, authToken });
  } else {
    const file = url.replace(/^file:/, '');
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    client = createLocalClient(path.resolve(file));
  }
  const db = new Db(client);
  await migrate(db);
  return db;
}

/** Cria/atualiza as tabelas (pode correr sempre: só acrescenta o que falta). */
async function migrate(db) {
  // Já está na versão atual? Então não há nada a fazer (arranque mais rápido nas funções do Netlify).
  try {
    const v = await db.get("SELECT value FROM settings WHERE key = 'schema_version'");
    if (v && Number(v.value) >= SCHEMA_VERSION) return;
  } catch { /* BD nova: a tabela settings ainda não existe */ }
  await db.script(SCHEMA_SQL);
  const cols = new Set((await db.all('PRAGMA table_info(bookings)')).map((c) => c.name));
  if (!cols.has('review_request')) await db.run('ALTER TABLE bookings ADD COLUMN review_request TEXT');
  if (!cols.has('review_request_at')) await db.run('ALTER TABLE bookings ADD COLUMN review_request_at TEXT');
  if (!cols.has('public_token')) {
    await db.run('ALTER TABLE bookings ADD COLUMN public_token TEXT');
    await db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_public_token ON bookings (public_token)');
  }
  // Aprovação das marcações online: NULL (não precisa) | 'pending' (por aceitar) | 'accepted' | 'declined'
  if (!cols.has('approval')) await db.run('ALTER TABLE bookings ADD COLUMN approval TEXT');
  // Pedido sem preferência de cabeleireira (o salão pode trocar a cabeleireira antes de aceitar)
  if (!cols.has('no_preference')) await db.run('ALTER TABLE bookings ADD COLUMN no_preference INTEGER NOT NULL DEFAULT 0');
  // Várias cabeleireiras: cada marcação e cada bloqueio pode pertencer a uma cabeleireira
  if (!cols.has('barber_id')) await db.run('ALTER TABLE bookings ADD COLUMN barber_id INTEGER REFERENCES barbers(id)');
  // Lembrete e confirmação por email (0 = por enviar, 2 = a enviar, 1 = enviado, -1 = não se envia), faltas e quem cancelou
  if (!cols.has('reminder_sent')) await db.run('ALTER TABLE bookings ADD COLUMN reminder_sent INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('reminder_sent_at')) await db.run('ALTER TABLE bookings ADD COLUMN reminder_sent_at TEXT');
  if (!cols.has('confirmation_sent')) await db.run('ALTER TABLE bookings ADD COLUMN confirmation_sent INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('no_show')) await db.run('ALTER TABLE bookings ADD COLUMN no_show INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('cancelled_by')) await db.run('ALTER TABLE bookings ADD COLUMN cancelled_by TEXT');
  // Caixa (pagamento, método e gorjeta) e marcações repetidas (mesma série)
  if (!cols.has('paid_at')) await db.run('ALTER TABLE bookings ADD COLUMN paid_at TEXT');
  if (!cols.has('pay_method')) await db.run('ALTER TABLE bookings ADD COLUMN pay_method TEXT');
  if (!cols.has('paid_cents')) await db.run('ALTER TABLE bookings ADD COLUMN paid_cents INTEGER');
  if (!cols.has('tip_cents')) await db.run('ALTER TABLE bookings ADD COLUMN tip_cents INTEGER NOT NULL DEFAULT 0');
  // Quanto a cliente ficou a dever nesta marcação (0 = nada; só conta enquanto a marcação não estiver paga)
  if (!cols.has('owed_cents')) await db.run('ALTER TABLE bookings ADD COLUMN owed_cents INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('series_id')) await db.run('ALTER TABLE bookings ADD COLUMN series_id TEXT');
  // Vários serviços na mesma marcação, corte grátis da fidelização e vale de oferta usado
  if (!cols.has('service_ids')) await db.run('ALTER TABLE bookings ADD COLUMN service_ids TEXT');
  if (!cols.has('loyalty_reward')) await db.run('ALTER TABLE bookings ADD COLUMN loyalty_reward INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('voucher_code')) await db.run('ALTER TABLE bookings ADD COLUMN voucher_code TEXT');
  if (!cols.has('voucher_cents')) await db.run('ALTER TABLE bookings ADD COLUMN voucher_cents INTEGER');
  if (!cols.has('barber_name')) await db.run('ALTER TABLE bookings ADD COLUMN barber_name TEXT');
  await db.run('CREATE INDEX IF NOT EXISTS idx_bookings_barber ON bookings (barber_id, status, start_at)');
  const barberCols = new Set((await db.all('PRAGMA table_info(barbers)')).map((c) => c.name));
  if (!barberCols.has('is_owner')) await db.run('ALTER TABLE barbers ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0');
  // Contas das cabeleireiras: palavra-passe própria (bcrypt); sessões e notificações de cada um
  if (!barberCols.has('password_hash')) await db.run('ALTER TABLE barbers ADD COLUMN password_hash TEXT');
  // Comissão da cabeleireira (% da faturação dele), para os relatórios
  if (!barberCols.has('commission_pct')) await db.run('ALTER TABLE barbers ADD COLUMN commission_pct INTEGER NOT NULL DEFAULT 0');
  // Fotos das cabeleireiras: numa tabela à parte (não pesam nas listas); photo_version muda o endereço quando a foto muda
  if (!barberCols.has('photo_version')) await db.run('ALTER TABLE barbers ADD COLUMN photo_version TEXT');
  await db.run('CREATE TABLE IF NOT EXISTS barber_photos (barber_id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL)');
  // Horário próprio de cada cabeleireira (por dia da semana; sem linha = horário do salão)
  await db.run(`CREATE TABLE IF NOT EXISTS barber_hours (barber_id INTEGER NOT NULL, weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    open_time TEXT, close_time TEXT, break_start TEXT, break_end TEXT, PRIMARY KEY (barber_id, weekday))`);
  // Galeria da página de apresentação (fotos de cortes)
  // Fotos de cada visita (evolução da cliente): só a gestão as vê
  await db.run('CREATE TABLE IF NOT EXISTS visit_photos (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL REFERENCES bookings(id), data TEXT NOT NULL, created_at TEXT NOT NULL)');
  await db.run('CREATE INDEX IF NOT EXISTS idx_visit_photos_booking ON visit_photos (booking_id)');
  // Stock de produtos e o histórico de cada alteração
  await db.run(`CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'un',
    quantity INTEGER NOT NULL DEFAULT 0, min_quantity INTEGER NOT NULL DEFAULT 0, cost_cents INTEGER, deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`);
  await db.run(`CREATE TABLE IF NOT EXISTS stock_moves (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL REFERENCES products(id), kind TEXT NOT NULL,
    delta INTEGER NOT NULL, quantity_after INTEGER NOT NULL, note TEXT, barber_id INTEGER, created_at TEXT NOT NULL)`);
  await db.run('CREATE INDEX IF NOT EXISTS idx_stock_moves_product ON stock_moves (product_id, id)');
  // Clientes importadas (ex.: Google Contactos): têm ficha mesmo sem marcações
  await db.run(`CREATE TABLE IF NOT EXISTS client_contacts (client_key TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT, email TEXT,
    birthday TEXT, source TEXT, created_at TEXT NOT NULL)`);
  // Hora proposta pelo salão num pedido (a cliente aceita ou não pelo link da marcação)
  const bookingCols2 = new Set((await db.all('PRAGMA table_info(bookings)')).map((c) => c.name));
  if (!bookingCols2.has('proposed_start_at')) await db.run('ALTER TABLE bookings ADD COLUMN proposed_start_at TEXT');
  if (!bookingCols2.has('proposed_end_at')) await db.run('ALTER TABLE bookings ADD COLUMN proposed_end_at TEXT');
  // Hora que a cliente tinha pedido (ou marcada) antes de ela própria a mudar: o salão vê "pedia 14:00"
  if (!bookingCols2.has('counter_from_start_at')) await db.run('ALTER TABLE bookings ADD COLUMN counter_from_start_at TEXT');
  if (!bookingCols2.has('proposed_at')) await db.run('ALTER TABLE bookings ADD COLUMN proposed_at TEXT');
  const moveCols = new Set((await db.all('PRAGMA table_info(stock_moves)')).map((c) => c.name));
  if (!moveCols.has('booking_id')) await db.run('ALTER TABLE stock_moves ADD COLUMN booking_id INTEGER REFERENCES bookings(id)'); // visita em que foi usado
  await db.run('CREATE INDEX IF NOT EXISTS idx_stock_moves_booking ON stock_moves (booking_id)');
  await db.run('CREATE TABLE IF NOT EXISTS gallery_photos (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)');
  // Vales de oferta (valor e saldo em cêntimos)
  await db.run(`CREATE TABLE IF NOT EXISTS vouchers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, value_cents INTEGER NOT NULL, balance_cents INTEGER NOT NULL,
    recipient TEXT, buyer TEXT, notes TEXT, expires_on TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL)`);
  // Ficha de anamnese capilar preenchida pela cliente (respostas em JSON, ligada à ficha pela chave da cliente)
  await db.run('CREATE TABLE IF NOT EXISTS anamnese (id INTEGER PRIMARY KEY AUTOINCREMENT, client_key TEXT NOT NULL, answers TEXT NOT NULL, consent_at TEXT NOT NULL, created_at TEXT NOT NULL)');
  await db.run('CREATE INDEX IF NOT EXISTS idx_anamnese_client ON anamnese (client_key, id)');
  // Link pessoal da ficha de anamnese (um por cliente): o que for preenchido nele vai sempre para essa cliente
  // Consentimento RGPD assinado no tablet (texto aceite + assinatura em PNG); o último por revogar é o que vale
  await db.run(`CREATE TABLE IF NOT EXISTS client_consents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_key TEXT NOT NULL, options TEXT NOT NULL,
    text TEXT NOT NULL, signed_name TEXT NOT NULL, signature BLOB NOT NULL, signed_at TEXT NOT NULL, revoked_at TEXT)`);
  await db.run('CREATE INDEX IF NOT EXISTS idx_consents_client ON client_consents (client_key, id)');
  await db.run('CREATE TABLE IF NOT EXISTS anamnese_links (token TEXT PRIMARY KEY, client_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)');
  // Telemóvel e email de quem preencheu (para saber se já a preencheu quando volta a marcar)
  const anamCols = new Set((await db.all('PRAGMA table_info(anamnese)')).map((c) => c.name));
  if (!anamCols.has('phone')) await db.run('ALTER TABLE anamnese ADD COLUMN phone TEXT');
  if (!anamCols.has('email')) await db.run('ALTER TABLE anamnese ADD COLUMN email TEXT');
  // Notas da ficha de cliente (chave: telemóvel, email ou nome)
  await db.run('CREATE TABLE IF NOT EXISTS client_notes (client_key TEXT PRIMARY KEY, notes TEXT NOT NULL, updated_at TEXT NOT NULL)');
  // Ficha de salão: alergias e cuidados, e a cor/fórmula usada (além das notas gerais)
  const noteCols = new Set((await db.all('PRAGMA table_info(client_notes)')).map((c) => c.name));
  if (!noteCols.has('allergies')) await db.run("ALTER TABLE client_notes ADD COLUMN allergies TEXT NOT NULL DEFAULT ''");
  if (!noteCols.has('formula')) await db.run("ALTER TABLE client_notes ADD COLUMN formula TEXT NOT NULL DEFAULT ''");
  // Serviços de cada cabeleireira (sem linha = faz o serviço com o preço e a duração normais)
  await db.run(`CREATE TABLE IF NOT EXISTS barber_services (barber_id INTEGER NOT NULL, service_id INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, price_cents INTEGER, duration_min INTEGER, PRIMARY KEY (barber_id, service_id))`);
  const sessionCols = new Set((await db.all('PRAGMA table_info(sessions)')).map((c) => c.name));
  if (!sessionCols.has('barber_id')) await db.run('ALTER TABLE sessions ADD COLUMN barber_id INTEGER'); // NULL = dona
  if (!sessionCols.has('owner_as')) await db.run('ALTER TABLE sessions ADD COLUMN owner_as INTEGER'); // qual das donas entrou
  const pushCols = new Set((await db.all('PRAGMA table_info(push_subscriptions)')).map((c) => c.name));
  if (!pushCols.has('barber_id')) await db.run('ALTER TABLE push_subscriptions ADD COLUMN barber_id INTEGER'); // NULL = dona
  const blockCols = new Set((await db.all('PRAGMA table_info(time_blocks)')).map((c) => c.name));
  if (!blockCols.has('barber_id')) await db.run('ALTER TABLE time_blocks ADD COLUMN barber_id INTEGER REFERENCES barbers(id)');
  const svcCols = new Set((await db.all('PRAGMA table_info(services)')).map((c) => c.name));
  if (!svcCols.has('deleted')) await db.run('ALTER TABLE services ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0');
  // Grupo (ex.: "Corte", "Cor") e descrição curta de cada serviço, para a lista da cliente parecer um menu de salão
  if (!svcCols.has('category')) await db.run("ALTER TABLE services ADD COLUMN category TEXT NOT NULL DEFAULT ''");
  if (!svcCols.has('description')) await db.run("ALTER TABLE services ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await db.run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', k, v);
  }
  await db.run("INSERT INTO settings (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", String(SCHEMA_VERSION));
}

module.exports = { openDb, migrate, Db, DEFAULT_SETTINGS };
