'use strict';
// Junta a app num ficheiro para enviar para o VPS:  npm run pacote  ->  salao-app.tar.gz
// Fica de fora o que é deste computador: dados, cópias, .env, node_modules, testes e vídeos.
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const out = path.join(root, 'salao-app.tar.gz');
const include = ['package.json', 'package-lock.json', 'server.js', '.env.example', 'README.md', 'src', 'public', 'scripts', 'deploy'];
const exclude = ['*.db', '*.db-wal', '*.db-shm', '.DS_Store'];

// Os scripts do VPS têm de ter finais de linha Linux (LF), senão o bash falha
const CR = String.fromCharCode(13);
for (const f of fs.readdirSync(path.join(root, 'deploy'))) {
  const p = path.join(root, 'deploy', f);
  const txt = fs.readFileSync(p, 'utf8');
  if (txt.includes(CR)) fs.writeFileSync(p, txt.split(CR).join(''));
}

for (const f of include) if (!fs.existsSync(path.join(root, f))) { console.error(`Falta ${f}`); process.exit(1); }
// No Windows usa o tar do sistema (C:\Windows\System32\tar.exe), não o do Git Bash
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
execFileSync(tar, ['-czf', out, ...exclude.flatMap((e) => ['--exclude', e]), ...include], { cwd: root, stdio: 'inherit' });
const kb = Math.round(fs.statSync(out).size / 1024);
console.log(`\nPacote criado: ${out} (${kb} KB)\nEnvie-o para o VPS (ver deploy/GUIA.md, passo 4).\n`);
