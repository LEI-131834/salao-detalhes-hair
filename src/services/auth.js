'use strict';
// Palavra-passe da gestão. O hash bcrypt fica na BD (settings.admin_password_hash) a partir do
// momento em que é mudada no painel ou com "npm run reset-password"; até lá usa-se o do .env
// (ADMIN_PASSWORD_HASH). A palavra-passe em claro nunca é guardada.
// Cada cabeleireira pode ter a sua palavra-passe (barbers.password_hash), definida pela dona.
const bcrypt = require('bcryptjs');
const { config } = require('../config');
const { HttpError } = require('../lib/validate');
const session = require('../lib/session');
const twofactor = require('./twofactor');

const MIN_LENGTH = 10;
const MAX_LENGTH = 200;
const BCRYPT_COST = 12;

async function getAdminHash(db) {
  const row = await db.get("SELECT value FROM settings WHERE key = 'admin_password_hash'");
  return (row && row.value) || config.adminPasswordHash || '';
}

async function verifyPassword(db, password) {
  const hash = await getAdminHash(db);
  if (!hash || typeof password !== 'string' || !password || password.length > MAX_LENGTH) return false;
  return bcrypt.compare(password, hash);
}

/** Regras mínimas para uma palavra-passe nova. Lança HttpError 400 com a explicação. */
function validateNewPassword(next, current = null) {
  if (typeof next !== 'string' || next.length < MIN_LENGTH) {
    throw new HttpError(400, `A nova palavra-passe tem de ter pelo menos ${MIN_LENGTH} caracteres.`, { fields: { next: 'Demasiado curta.' } });
  }
  if (next.length > MAX_LENGTH) throw new HttpError(400, 'A nova palavra-passe é demasiado longa.', { fields: { next: 'Demasiado longa.' } });
  if (/^(.)\1+$/.test(next) || /^(0123456789|1234567890|qwertyuiop|palavrapasse|password12)/i.test(next)) {
    throw new HttpError(400, 'Essa palavra-passe é demasiado fácil de adivinhar.', { fields: { next: 'Demasiado fácil.' } });
  }
  if (current !== null && next === current) {
    throw new HttpError(400, 'A nova palavra-passe tem de ser diferente da atual.', { fields: { next: 'Igual à atual.' } });
  }
}

/** Guarda um hash novo e termina todas as sessões exceto `keepToken` (a de quem fez a mudança). */
async function setPassword(db, next, { keepToken = null } = {}) {
  const hash = await bcrypt.hash(next, BCRYPT_COST);
  await db.tx(async (t) => {
    await t.run("INSERT INTO settings (key, value) VALUES ('admin_password_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", hash);
    await session.destroyAllSessions(t, { except: keepToken, scope: 'owner' });
    // Atualiza a impressão usada no arranque, para não terminar de novo a sessão mantida
    await session.recordPasswordFingerprint(t, hash);
    await twofactor.bumpTrustEpoch(t); // dispositivos lembrados voltam a pedir o código
  });
  return hash;
}

/** Mudança feita na gestão no painel: exige a palavra-passe atual. */
async function changePassword(db, { current, next }, { keepToken }) {
  if (!(await verifyPassword(db, current))) {
    throw new HttpError(400, 'A palavra-passe atual está incorreta.', { fields: { current: 'Incorreta.' } });
  }
  validateNewPassword(next, current);
  await setPassword(db, next, { keepToken });
}

/* ---------- Contas das cabeleireiras ---------- */

/** Cabeleireira ativa com acesso à gestão (tem palavra-passe), ou undefined. */
async function getBarberAccount(db, barberId) {
  if (!Number.isInteger(barberId) || barberId < 1) return undefined;
  return db.get('SELECT * FROM barbers WHERE id = ? AND deleted = 0 AND active = 1 AND password_hash IS NOT NULL', barberId);
}

async function verifyBarberPassword(db, barberId, password) {
  const b = await getBarberAccount(db, barberId);
  if (!b || typeof password !== 'string' || !password || password.length > MAX_LENGTH) return null;
  return (await bcrypt.compare(password, b.password_hash)) ? b : null;
}

/** A dona define (ou repõe) a palavra-passe de uma cabeleireira. Termina as sessões abertas dessa cabeleireira. */
async function setBarberPassword(db, barberId, next) {
  validateNewPassword(next);
  const hash = await bcrypt.hash(next, BCRYPT_COST);
  return db.tx(async (t) => {
    const r = await t.run('UPDATE barbers SET password_hash = ? WHERE id = ? AND deleted = 0', hash, barberId);
    if (!r.changes) throw new HttpError(404, 'Cabeleireira não encontrada.');
    await session.destroyAllSessions(t, { scope: barberId });
  });
}

/** Tira o acesso à gestão a uma cabeleireira (e termina as sessões dele). */
async function clearBarberPassword(db, barberId) {
  await db.tx(async (t) => {
    await t.run('UPDATE barbers SET password_hash = NULL WHERE id = ?', barberId);
    await session.destroyAllSessions(t, { scope: barberId });
  });
}

/** O própria cabeleireira muda a palavra-passe: exige a atual; mantém a sessão de quem mudou. */
async function changeBarberPassword(db, barberId, { current, next }, { keepToken }) {
  if (!(await verifyBarberPassword(db, barberId, current))) {
    throw new HttpError(400, 'A palavra-passe atual está incorreta.', { fields: { current: 'Incorreta.' } });
  }
  validateNewPassword(next, current);
  const hash = await bcrypt.hash(next, BCRYPT_COST);
  await db.tx(async (t) => {
    await t.run('UPDATE barbers SET password_hash = ? WHERE id = ?', hash, barberId);
    await session.destroyAllSessions(t, { except: keepToken, scope: barberId });
  });
}

module.exports = {
  getAdminHash, verifyPassword, validateNewPassword, setPassword, changePassword, MIN_LENGTH,
  getBarberAccount, verifyBarberPassword, setBarberPassword, clearBarberPassword, changeBarberPassword,
};
