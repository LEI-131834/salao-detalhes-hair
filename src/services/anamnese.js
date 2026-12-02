'use strict';
// Ficha de anamnese capilar: a cliente preenche num link e as respostas ficam ligadas à ficha dela.
// A cliente é reconhecida como no resto da app: pelo telemóvel, senão pelo email (ver services/clients.js).
const crypto = require('node:crypto');
const { HttpError, normalizeEmail, normalizePhone, normalizeName } = require('../lib/validate');
const anamnese = require('../lib/anamnese');

/**
 * Descobre a que ficha de cliente pertencem os dados: uma cliente que já tenha marcações (ou contacto
 * importado) com o mesmo telemóvel ou email; senão cria-se um contacto novo (aparece na lista de clientes).
 */
async function resolveClient(db, { name, phone, email, birthday }, now) {
  const byPhone = phone ? await db.get("SELECT customer_phone, customer_email, customer_name FROM bookings WHERE customer_phone = ? LIMIT 1", phone) : null;
  const contactByPhone = phone ? await db.get('SELECT client_key FROM client_contacts WHERE phone = ? LIMIT 1', phone) : null;
  if (byPhone) return { key: `p:${phone}`, created: false };
  if (contactByPhone) return { key: contactByPhone.client_key, created: false };
  // Já veio por email (com ou sem telemóvel nas marcações)?
  if (email) {
    const b = await db.get("SELECT customer_phone, customer_email, customer_name FROM bookings WHERE lower(customer_email) = ? ORDER BY id DESC LIMIT 1", email);
    if (b) return { key: b.customer_phone ? `p:${b.customer_phone}` : `e:${String(b.customer_email).toLowerCase()}`, created: false };
    const c = await db.get('SELECT client_key FROM client_contacts WHERE lower(email) = ? LIMIT 1', email);
    if (c) return { key: c.client_key, created: false };
  }
  const key = phone ? `p:${phone}` : `e:${email}`;
  await db.run('INSERT OR IGNORE INTO client_contacts (client_key, name, phone, email, birthday, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    key, name, phone || null, email || null, birthday || null, 'ficha', now.toISOString());
  return { key, created: true };
}

const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** Link pessoal da cliente (cria-o na primeira vez; depois é sempre o mesmo). Devolve o código. */
async function linkTokenFor(db, key, now) {
  const row = await db.get('SELECT token FROM anamnese_links WHERE client_key = ?', key);
  if (row) return row.token;
  const token = crypto.randomBytes(15).toString('base64url');
  await db.run('INSERT OR IGNORE INTO anamnese_links (token, client_key, created_at) VALUES (?, ?, ?)', token, key, now.toISOString());
  return (await db.get('SELECT token FROM anamnese_links WHERE client_key = ?', key)).token;
}

/** A cliente de um link pessoal (ou 404). */
async function keyForToken(db, token) {
  const row = TOKEN_RE.test(String(token || '')) ? await db.get('SELECT client_key FROM anamnese_links WHERE token = ?', token) : null;
  if (!row) throw new HttpError(404, 'Este link da ficha já não é válido. Peça um novo ao salão.');
  return row.client_key;
}

/** Nome, telemóvel e email já conhecidos, para virem preenchidos no link pessoal. */
async function prefillForToken(db, token) {
  const key = await keyForToken(db, token);
  const c = await db.get('SELECT name, phone, email FROM client_contacts WHERE client_key = ?', key);
  const b = await db.get(`SELECT customer_name AS name, customer_phone AS phone, customer_email AS email FROM bookings
    WHERE (customer_phone IS NOT NULL AND 'p:' || customer_phone = ?) OR (customer_email IS NOT NULL AND 'e:' || lower(customer_email) = ?)
    ORDER BY id DESC LIMIT 1`, key, key);
  const pick = (f) => (b && b[f]) || (c && c[f]) || '';
  return { nome: pick('name'), telemovel: pick('phone'), email: pick('email') };
}

/** Guarda uma ficha preenchida pela cliente. Devolve { key, id }. Com `token` (link pessoal), fica sempre nessa cliente. */
async function submit(db, input, now) {
  const body = input && typeof input === 'object' ? input : {};
  const linkedKey = body.token ? await keyForToken(db, body.token) : null;
  if (body.consent !== true) throw new HttpError(400, 'Para enviar a ficha tem de aceitar o tratamento dos seus dados.');
  const { answers, errors } = anamnese.validate(body.answers);
  if (errors.length) throw new HttpError(400, errors[0], { errors });
  const name = normalizeName(answers.nome);
  if (!name) throw new HttpError(400, 'Indique o nome completo.');
  const email = normalizeEmail(answers.email || '');
  if (!email) throw new HttpError(400, 'Indique um email válido.');
  let phone = null;
  if (answers.telemovel) {
    phone = normalizePhone(answers.telemovel);
    if (!phone) throw new HttpError(400, 'Indique um telemóvel português válido (9 dígitos), ou deixe em branco.');
    answers.telemovel = phone;
  }
  answers.nome = name;
  answers.email = email;
  const { key } = linkedKey ? { key: linkedKey } : await resolveClient(db, { name, phone, email, birthday: answers.nascimento }, now);
  // Link pessoal de uma cliente importada: completa o telemóvel, o email e o aniversário que faltem na ficha
  if (linkedKey) {
    await db.run('UPDATE client_contacts SET phone = COALESCE(phone, ?), email = COALESCE(email, ?), birthday = COALESCE(birthday, ?) WHERE client_key = ?',
      phone, email, answers.nascimento || null, key);
  }
  const r = await db.run('INSERT INTO anamnese (client_key, answers, consent_at, created_at, phone, email) VALUES (?, ?, ?, ?, ?, ?)',
    key, JSON.stringify(answers), now.toISOString(), now.toISOString(), phone, email);
  return { key, id: Number(r.lastInsertRowid || 0), name };
}

/**
 * É a primeira vez desta pessoa? Sem marcações anteriores (de qualquer estado) e sem ficha preenchida,
 * pelo telemóvel ou pelo email. Usado para pedir a ficha antes da primeira marcação online.
 */
async function needed(db, { phone = null, email = null } = {}) {
  const p = phone || null;
  const e = email ? String(email).toLowerCase() : null;
  if (!p && !e) return false;
  const booked = await db.get('SELECT 1 AS x FROM bookings WHERE (? IS NOT NULL AND customer_phone = ?) OR (? IS NOT NULL AND lower(customer_email) = ?) LIMIT 1', p, p, e, e);
  if (booked) return false;
  const filled = await db.get('SELECT 1 AS x FROM anamnese WHERE (? IS NOT NULL AND phone = ?) OR (? IS NOT NULL AND lower(email) = ?) LIMIT 1', p, p, e, e);
  return !filled;
}

/** A ficha mais recente da cliente, já em secções legíveis (ou null). */
async function latestForKey(db, key) {
  const row = await db.get('SELECT id, answers, created_at FROM anamnese WHERE client_key = ? ORDER BY id DESC LIMIT 1', key);
  if (!row) return null;
  let answers = {};
  try { answers = JSON.parse(row.answers); } catch { /* ficha danificada: mostra vazia */ }
  const count = await db.get('SELECT COUNT(*) AS n FROM anamnese WHERE client_key = ?', key);
  return { id: row.id, submittedAt: row.created_at, versions: count ? count.n : 1, sections: anamnese.readable(answers), alerts: alertsFrom(answers) };
}

/** Avisos importantes para a cabeleireira (alergias, gravidez…), para aparecerem em destaque. */
function alertsFrom(a) {
  const out = [];
  const allergies = Array.isArray(a.alergias) ? a.alergias.filter((x) => x !== 'Não tenho alergias conhecidas' && x !== 'Não sei') : [];
  if (allergies.length) out.push(`Alergias: ${allergies.join(', ')}${a.alergias_desc ? ` (${a.alergias_desc})` : ''}`);
  return out;
}

/** Chaves das clientes que já preencheram a ficha (para a lista de clientes). */
async function keysWithForm(db) {
  return new Set((await db.all('SELECT DISTINCT client_key FROM anamnese')).map((r) => r.client_key));
}

module.exports = { needed, submit, latestForKey, keysWithForm, resolveClient, linkTokenFor, prefillForToken };
