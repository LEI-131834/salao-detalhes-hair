'use strict';
// Consentimento RGPD assinado pela cliente no tablet do salão (com caneta ou com o dedo).
// Guarda-se o texto exato que ela aceitou, as autorizações que marcou e a assinatura (PNG),
// para o salão poder mostrar mais tarde o que foi autorizado e quando.
const { config } = require('../config');
const { HttpError } = require('../lib/validate');

const MAX_SIG_BYTES = 200 * 1024;
const VERSION = 1;

/** Autorizações que a cliente pode marcar. A primeira é obrigatória (sem ela não há ficha). */
function options(shop = config.shopName) {
  return [
    { id: 'dados', required: true, label: `Autorizo o ${shop} a guardar os meus dados pessoais (nome, contactos e histórico de marcações) para gerir as minhas marcações e a minha ficha de cliente.` },
    { id: 'saude', label: 'Autorizo que guardem informação sobre a minha saúde e o meu cabelo (alergias, cuidados, ficha de anamnese) para preparar os tratamentos com segurança.' },
    { id: 'fotos', label: 'Autorizo que tirem fotos do meu cabelo e as guardem na minha ficha, para acompanhar a evolução dos tratamentos.' },
    { id: 'redes', label: 'Autorizo que usem fotos do meu cabelo nas redes sociais e no site do salão.' },
  ];
}

function rightsText(shop = config.shopName) {
  return `Os seus dados são usados só pelo ${shop} e não são vendidos nem partilhados para fins comerciais. `
    + 'Pode consultar, corrigir ou apagar os seus dados, ou retirar qualquer autorização, a qualquer momento, pedindo no salão. '
    + `Mais informação em ${config.baseUrl}/privacidade.`;
}

/** O que o tablet mostra à cliente antes de assinar. */
function form() {
  return { version: VERSION, options: options(), rights: rightsText() };
}

function present(r) {
  if (!r) return null;
  const chosen = JSON.parse(r.options);
  return {
    id: r.id,
    signedAt: r.signed_at,
    signedName: r.signed_name,
    options: options().map((o) => ({ id: o.id, label: o.label, accepted: chosen.includes(o.id) })),
    signatureUrl: `/api/admin/consents/${r.id}/signature`,
  };
}

/** Consentimento em vigor (o último assinado). */
async function currentForKey(db, key) {
  return present(await db.get('SELECT id, options, signed_name, signed_at FROM client_consents WHERE client_key = ? AND revoked_at IS NULL ORDER BY id DESC LIMIT 1', key));
}

/** Grava um consentimento assinado. Verifica os bytes da assinatura (PNG), não o tipo declarado. */
async function sign(db, key, { name, accepted, signature } = {}, now) {
  const signedName = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (signedName.length < 2) throw new HttpError(400, 'Escreva o nome de quem assina.');
  const valid = new Set(options().map((o) => o.id));
  const chosen = [...new Set(Array.isArray(accepted) ? accepted.filter((id) => valid.has(id)) : [])];
  if (!chosen.includes('dados')) throw new HttpError(400, 'Sem a primeira autorização não é possível guardar a ficha da cliente.');
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof signature === 'string' ? signature : '');
  if (!m) throw new HttpError(400, 'Falta a assinatura.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 60 || buf.readUInt32BE(0) !== 0x89504e47) throw new HttpError(400, 'Assinatura inválida.');
  if (buf.length > MAX_SIG_BYTES) throw new HttpError(400, 'A assinatura é demasiado grande.');
  // O texto exato que foi aceite fica guardado com a assinatura
  const text = JSON.stringify({ version: VERSION, options: options().filter((o) => chosen.includes(o.id)).map((o) => o.label), rights: rightsText() });
  const at = now.toISOString();
  await db.run('UPDATE client_consents SET revoked_at = ? WHERE client_key = ? AND revoked_at IS NULL', at, key);
  await db.run('INSERT INTO client_consents (client_key, options, text, signed_name, signature, signed_at) VALUES (?, ?, ?, ?, ?, ?)',
    key, JSON.stringify(chosen), text, signedName, buf, at);
  return currentForKey(db, key);
}

/** A cliente retirou o consentimento: deixa de estar em vigor (o registo fica, como prova do que foi assinado antes). */
async function revoke(db, key, now) {
  await db.run('UPDATE client_consents SET revoked_at = ? WHERE client_key = ? AND revoked_at IS NULL', now.toISOString(), key);
  return null;
}

async function signatureOf(db, id) {
  const r = await db.get('SELECT client_key, signature FROM client_consents WHERE id = ?', id);
  return r ? { clientKey: r.client_key, bytes: Buffer.from(r.signature) } : null;
}

module.exports = { form, sign, revoke, currentForKey, signatureOf, MAX_SIG_BYTES };
