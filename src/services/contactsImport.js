'use strict';
// Importar fichas de clientes do Google Contactos: ficheiro "Google CSV" (contacts.google.com → Exportar).
// Cada contacto com nome passa a ter ficha, mesmo sem marcações. Se a cliente já existir (mesmo
// telemóvel ou email), só se completam os dados que faltam: nada do que já está na app é apagado.
const { HttpError, cleanText, normalizePhone, normalizeEmail } = require('../lib/validate');

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_CONTACTS = 5000;

/** CSV com aspas (RFC 4180): vírgulas, aspas e mudanças de linha dentro de campos. */
function parseCsv(text, sep) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

// Cabeçalhos do Google (em inglês ou em português)
const NAME = ['Name', 'Nome'];
const FIRST = ['First Name', 'Given Name', 'Nome próprio', 'Primeiro nome'];
const MIDDLE = ['Middle Name', 'Additional Name', 'Nome do meio'];
const LAST = ['Last Name', 'Family Name', 'Apelido', 'Sobrenome'];
const NOTES = ['Notes', 'Notas'];
const BIRTHDAY = ['Birthday', 'Aniversário', 'Data de nascimento'];
const PHONE_RE = /^(phone|telefone|telemóvel) \d+ - (value|valor)$/i;
const EMAIL_RE = /^(e-?mail) \d+ - (value|valor)$/i;

/** "1990-03-12" ou "--03-12" (sem ano) → o mesmo formato, validado; senão null. */
function parseBirthday(v) {
  const s = String(v || '').trim();
  const m = /^(\d{4}|-)-?(\d{2})-(\d{2})$/.exec(s) || /^--(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [year, month, day] = m.length === 4 ? [m[1] === '-' ? null : m[1], m[2], m[3]] : [null, m[1], m[2]];
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return null;
  return year ? `${year}-${month}-${day}` : `--${month}-${day}`;
}

const ORG = ['Organization Name', 'Organization 1 - Name', 'Empresa', 'Organização'];
const TITLE = ['Organization Title', 'Organization 1 - Title', 'Cargo'];
const CITY = ['Address 1 - City', 'Cidade', 'Localidade'];
const ADDRESS = ['Address 1 - Formatted', 'Morada'];
const NIF_RE = /^(?:contribuinte|nif)?\s*[:=]?\s*(\d{9,10})$/i;

/** "Contribuinte : 123456789" ou só "123456789" → "123456789"; senão null. */
const nifOf = (v) => { const m = NIF_RE.exec(String(v || '').trim()); return m ? m[1] : null; };

function contactFrom(rec) {
  const get = (names) => { for (const n of names) if (rec[n] && rec[n].trim()) return rec[n].trim(); return ''; };
  const values = (re) => Object.keys(rec).filter((k) => re.test(k.trim()))
    .flatMap((k) => String(rec[k] || '').split(':::').map((v) => v.trim()).filter(Boolean));
  // O NIF às vezes vem no apelido, na empresa ou no cargo: sai do nome e vai para as notas
  const nifs = [];
  const notNif = (v) => { const n = nifOf(v); if (n) { nifs.push(n); return ''; } return v; };
  const last = notNif(get(LAST));
  const name = cleanText(get(NAME) || [get(FIRST), get(MIDDLE), last].filter(Boolean).join(' '), 80);
  const phones = values(PHONE_RE);
  const phone = phones.map(normalizePhone).find(Boolean) || null;
  const email = values(EMAIL_RE).map(normalizeEmail).find(Boolean) || null;
  // O que elas escreveram à volta do contacto (quem é, NIF, terra, números estrangeiros) fica no topo das notas
  const about = [notNif(get(ORG)), notNif(get(TITLE))].map((v) => v.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const city = get(CITY) || get(ADDRESS).split('\n').map((l) => l.trim()).filter((l) => l && !/^[A-Z]{2}$/.test(l)).join(', ');
  const foreign = [...new Set(phones.filter((p) => !normalizePhone(p)))];
  const head = [
    about.length ? `Quem é: ${about.join(' · ')}` : '',
    nifs.length ? `NIF: ${[...new Set(nifs)].join(', ')}` : '',
    city ? `Terra: ${city.replace(/\s+/g, ' ')}` : '',
    foreign.length ? `Telefone: ${foreign.join(', ')}` : '',
  ].filter(Boolean).join('\n');
  const body = String(get(NOTES)).replace(/\r\n/g, '\n').trim();
  const notes = [head, body].filter(Boolean).join('\n\n').slice(0, 2000);
  return { name, phone, email, notes, birthday: parseBirthday(get(BIRTHDAY)) };
}

const keyOf = (c) => (c.phone ? `p:${c.phone}` : c.email ? `e:${c.email}` : `n:${c.name.toLowerCase()}`);

/**
 * Importa o CSV. Devolve { total, added, updated, skipped, notes }:
 * added = fichas novas; updated = já existiam (completaram-se dados); skipped = linhas sem nome.
 */
async function importContacts(db, csv, now = new Date()) {
  if (typeof csv !== 'string' || !csv.trim()) throw new HttpError(400, 'Escolha o ficheiro exportado do Google Contactos.');
  if (Buffer.byteLength(csv, 'utf8') > MAX_BYTES) throw new HttpError(400, 'O ficheiro é demasiado grande (máx. 3 MB).');
  const text = csv.replace(/^﻿/, '');
  const firstLine = text.slice(0, text.search(/\r?\n/) === -1 ? text.length : text.search(/\r?\n/));
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = parseCsv(text, sep);
  if (rows.length < 2) throw new HttpError(400, 'O ficheiro não tem contactos.');
  const header = rows[0].map((h) => h.trim());
  const hasName = header.some((h) => [...NAME, ...FIRST, ...LAST].includes(h));
  if (!hasName) throw new HttpError(400, 'Este ficheiro não parece um CSV do Google Contactos. Exporte em "Google CSV".');
  if (rows.length - 1 > MAX_CONTACTS) throw new HttpError(400, `No máximo ${MAX_CONTACTS} contactos de cada vez.`);

  const byKey = new Map();
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const rec = Object.fromEntries(header.map((h, i) => [h, r[i] || '']));
    const c = contactFrom(rec);
    if (c.name.length < 2) { skipped++; continue; }
    const prev = byKey.get(keyOf(c));
    // O mesmo contacto duas vezes: junta as notas em vez de perder as da segunda
    if (prev) { if (c.notes && !prev.notes.includes(c.notes)) prev.notes = [prev.notes, c.notes].filter(Boolean).join('\n\n').slice(0, 2000); }
    else byKey.set(keyOf(c), c);
  }

  let added = 0;
  let updated = 0;
  let notes = 0;
  await db.tx(async (t) => {
    for (const [key, c] of byKey) {
      const existing = await t.get('SELECT * FROM client_contacts WHERE client_key = ?', key);
      if (existing) {
        await t.run(`UPDATE client_contacts SET phone = COALESCE(phone, ?), email = COALESCE(email, ?), birthday = COALESCE(birthday, ?) WHERE client_key = ?`,
          c.phone, c.email, c.birthday, key);
        updated++;
      } else {
        const hasBookings = await t.get(`SELECT 1 AS x FROM bookings WHERE customer_phone = ? OR (? IS NOT NULL AND lower(customer_email) = ?) LIMIT 1`, c.phone || '', c.email, c.email);
        await t.run('INSERT INTO client_contacts (client_key, name, phone, email, birthday, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          key, c.name, c.phone, c.email, c.birthday, 'google', now.toISOString());
        if (hasBookings) updated++; else added++;
      }
      // As notas do Google entram na ficha só se ela ainda não tiver notas
      if (c.notes && !(await t.get('SELECT 1 AS x FROM client_notes WHERE client_key = ?', key))) {
        await t.run('INSERT INTO client_notes (client_key, notes, formula, allergies, updated_at) VALUES (?, ?, ?, ?, ?)', key, c.notes, '', '', now.toISOString());
        notes++;
      }
    }
  });
  return { total: rows.length - 1, added, updated, skipped, notes };
}

/** "12 de março" (e o ano, se houver). */
function birthdayLabel(b) {
  if (!b) return null;
  const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const m = /^(?:(\d{4})|-)-(\d{2})-(\d{2})$/.exec(b);
  if (!m) return null;
  return `${Number(m[3])} de ${MONTHS[Number(m[2]) - 1]}${m[1] ? ` de ${m[1]}` : ''}`;
}

module.exports = { importContacts, parseCsv, birthdayLabel };
