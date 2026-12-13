// Instala a plataforma na conta Cloudflare: cria o banco D1 e o KV (se ainda não existirem), grava os ids no
// wrangler.toml, define a senha do administrador e publica. Uso: CLOUDFLARE_API_TOKEN=... npm run instalar
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

const w = (args, input) => execSync('npx wrangler ' + args, { encoding: 'utf8', input, stdio: [input ? 'pipe' : 'inherit', 'pipe', 'pipe'] });
let toml = readFileSync('wrangler.toml', 'utf8');
const ZERO_D1 = '00000000-0000-0000-0000-000000000000', ZERO_KV = '00000000000000000000000000000000';

if (toml.includes(ZERO_D1)) {
  let id = null;
  try { const lista = JSON.parse(w('d1 list --json')); const x = lista.find(d => d.name === 'policiamento-preditivo'); if (x) id = x.uuid; } catch (e) {}
  if (!id) { const out = w('d1 create policiamento-preditivo'); id = (out.match(/"?database_id"?\s*[=:]\s*"([0-9a-f-]{36})"/) || [])[1]; }
  if (!id) throw new Error('Não consegui criar o banco D1.');
  toml = toml.replace(ZERO_D1, id); console.log('Banco D1:', id);
}
if (toml.includes(ZERO_KV)) {
  let id = null;
  try { const lista = JSON.parse(w('kv namespace list')); const x = lista.find(n => /policiamento-preditivo-bases|bases$/.test(n.title)); if (x) id = x.id; } catch (e) {}
  if (!id) { const out = w('kv namespace create bases'); id = (out.match(/id\s*[=:]\s*"([0-9a-f]{32})"/) || [])[1]; }
  if (!id) throw new Error('Não consegui criar o KV.');
  toml = toml.replace(ZERO_KV, id); console.log('KV:', id);
}
writeFileSync('wrangler.toml', toml);

console.log('Publicando…');
console.log(w('deploy'));
let senha = process.env.ADMIN_SENHA;
if (!senha) { const rl = createInterface({ input: process.stdin, output: process.stdout }); senha = await rl.question('Senha do administrador (mínimo 8 caracteres; Enter para manter a atual): '); rl.close(); }
if (senha) { if (senha.length < 8) throw new Error('Senha curta demais.'); w('secret put ADMIN_SENHA', senha); console.log('Senha do administrador definida (usuário: admin).'); }
console.log('Pronto. Abra o endereço *.workers.dev mostrado acima e entre em Gestão como admin.');
