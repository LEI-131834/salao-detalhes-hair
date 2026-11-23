'use strict';
// Abre a app na internet através de um túnel rápido do Cloudflare (para mostrar a alguém ou testar no telemóvel).
//   npm run tunel
// Arranca o túnel, espera pelo link https://….trycloudflare.com e só então arranca o servidor com:
//   TRUST_PROXY=loopback  → confia no cloudflared (que liga a partir deste computador) para saber que o pedido veio em HTTPS;
//                           sem isto a proteção de origem recusa as entradas na gestão ("origem inválida").
//   BASE_URL=<link>       → os links dos emails e do calendário apontam para o túnel.
// O link muda sempre que o túnel é reiniciado.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const port = process.env.PORT || '3000';
const candidates = [process.env.CLOUDFLARED, 'C:/Program Files (x86)/cloudflared/cloudflared.exe', 'C:/Program Files/cloudflared/cloudflared.exe'].filter(Boolean);
const bin = candidates.find((p) => fs.existsSync(p)) || 'cloudflared';

const tunnel = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
tunnel.on('error', (e) => { console.error(`[túnel] Não consegui correr o cloudflared (${bin}): ${e.message}`); process.exit(1); });
tunnel.on('exit', (code) => { console.error(`[túnel] O cloudflared terminou (código ${code}).`); process.exit(1); });
process.on('SIGINT', () => { tunnel.kill(); process.exit(0); });

let started = false;
const onData = (buf) => {
  const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(buf));
  if (!m || started) return;
  started = true;
  process.env.BASE_URL = m[0];
  process.env.TRUST_PROXY = process.env.TRUST_PROXY || 'loopback';
  // Na demonstração mostra-se também o stock de produtos (um extra à parte); PLANO_STOCK=0 no .env desliga-o
  if (process.env.PLANO_STOCK === undefined) process.env.PLANO_STOCK = '1';
  require('../server.js');
  console.log(`\n[túnel] Link público: ${m[0]}\n[túnel] Gestão:       ${m[0]}/gestao\n`);
};
tunnel.stdout.on('data', onData);
tunnel.stderr.on('data', onData);
