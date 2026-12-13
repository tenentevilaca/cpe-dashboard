/**
 * Plataforma de Policiamento Preditivo — servidor (Cloudflare Worker).
 *
 * O que fica aqui: configuração da unidade (nome, brasão, hierarquia, indicadores, abrangência, setores), bases de
 * ocorrências (KV, comprimidas pelo navegador), gestores e sessões, planos do gestor, execução do cartão programa
 * (GPS, acompanhamento, auditoria) e rota dinâmica (monitor a cada 15 min). As contas pesadas (agregação, modelos,
 * rotas) rodam no navegador, como no projeto original: o Worker só guarda e entrega dados.
 *
 * Segredos (Cloudflare ▸ Worker ▸ Configurações ▸ Variáveis e segredos): ADMIN_SENHA (usuário "admin").
 */

const LIM = { SESSAO_MS: 6 * 3600e3, TENTATIVAS: 5, BLOQUEIO_MS: 15 * 60e3, MAX_PONTOS: 25, MAX_PARADAS: 25, MAX_TRILHA: 4000,
  TOL_CHEGADA_M: 500, TOL_PRECISAO_M: 300, BASE_MAX: 24 * 1024 * 1024, PBKDF2: 20000 };
const PROP = { RAIO_KM: 15, GANHO: 1.3, CHUVA_P: 0.5, RESFRIAR_MIN: 60, EXPIRA_MIN: 45 };
const NIVEIS = ['cia', 'pelotao', 'grupamento'];

/* ---------------------------------------------------------------- utilidades */
const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const key = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const limpa = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, max || 120);
const round = (n, d) => { const f = Math.pow(10, d); return Math.round(n * f) / f; };
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const uid = n => crypto.randomUUID().replace(/-/g, '').slice(0, n || 12);
const isoOk = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const horaOk = h => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(h || ''));
function distM(a, b) { const R = 6371000, r = Math.PI / 180, dLa = (b[0] - a[0]) * r, dLo = (b[1] - a[1]) * r;
  const x = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
function iguais(a, b) { a = String(a || ''); b = String(b || ''); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; }
async function hashSenha(salt, senha) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(senha)), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: LIM.PBKDF2 }, k, 256));
}
async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)))); }
function relogio(env, d) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: env.FUSO || 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d || new Date()).map(x => [x.type, x.value]));
  return { data: p.year + '-' + p.month + '-' + p.day, hora: p.hour + ':' + p.minute };
}
const hoje = env => relogio(env).data;
const agora = env => { const r = relogio(env); return r.data + ' ' + r.hora; };
const hhmm = (env, ms) => relogio(env, new Date(ms)).hora;
class Erro extends Error {}

/* ---------------------------------------------------------------- banco (D1) */
let PRONTO = false;
async function schema(env) {
  if (PRONTO) return;
  await env.DB.batch([
    'CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT NOT NULL, atualizado TEXT)',
    'CREATE TABLE IF NOT EXISTS usuarios (usuario TEXT PRIMARY KEY, dados TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS sessoes (token TEXT PRIMARY KEY, usuario TEXT NOT NULL, expira INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS falhas (chave TEXT PRIMARY KEY, n INTEGER NOT NULL, ate INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS planos (id TEXT PRIMARY KEY, dados TEXT NOT NULL, data_ini TEXT, data_fim TEXT)',
    'CREATE TABLE IF NOT EXISTS execucoes (id TEXT PRIMARY KEY, data TEXT NOT NULL, dados TEXT NOT NULL)',
    'CREATE INDEX IF NOT EXISTS execucoes_data ON execucoes(data)',
    'CREATE TABLE IF NOT EXISTS live (id TEXT PRIMARY KEY, dados TEXT NOT NULL, t INTEGER NOT NULL, fim INTEGER NOT NULL DEFAULT 0)',
    'CREATE TABLE IF NOT EXISTS propostas (id TEXT PRIMARY KEY, exec_id TEXT, status TEXT, criado_em TEXT, dados TEXT NOT NULL)'
  ].map(s => env.DB.prepare(s)));
  PRONTO = true;
}
const q1 = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const qa = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const obj = r => (r ? JSON.parse(r.dados) : null);

async function cfgGet(env, k, padrao) { const r = await q1(env, 'SELECT v FROM config WHERE k = ?', k); return r ? JSON.parse(r.v) : padrao; }
async function cfgSet(env, k, v) { await run(env, 'INSERT INTO config (k, v, atualizado) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, atualizado = excluded.atualizado', k, JSON.stringify(v), agora(env)); }

/* ---------------------------------------------------------------- configuração */
const PADRAO = {
  unidade: { nome: 'Unidade de Polícia', sigla: 'PM', subtitulo: 'Policiamento preditivo', cor: '#c6ad62', brasao: '' },
  hierarquia: { tipo: 'area', n1: 'Cia', n2: 'Pelotão', n3: 'Setor', local: 'Bairro', todos: 'Toda a área' },
  indicadores: [],
  abrangencia: { tipo: 'municipio', municipio: null, bairros: [], poligono: null, perimetro: null },
  setores: [],
  bases: [],
  parametros: { raioM: 500, osrm: 'https://router.project-osrm.org' }
};
const PARTES = Object.keys(PADRAO);
async function configPublica(env) {
  const out = {};
  for (const k of PARTES) out[k] = await cfgGet(env, k, PADRAO[k]);
  const ac = await cfgGet(env, 'acesso', {});
  out.acesso = { pin: !!ac.hash };
  out.adminDefinido = !!env.ADMIN_SENHA;
  out.hoje = hoje(env);
  return out;
}
function validaParte(k, v) {
  const lista = (a, n) => (Array.isArray(a) ? a.slice(0, n) : []);
  if (k === 'unidade') {
    const b = String(v.brasao || '');
    if (b && (!/^data:image\/(png|webp|jpeg);base64,/.test(b) || b.length > 400000)) throw new Erro('Brasão inválido ou grande demais (máx. ~300 KB).');
    return { nome: limpa(v.nome, 80) || PADRAO.unidade.nome, sigla: limpa(v.sigla, 20), subtitulo: limpa(v.subtitulo, 100), cor: /^#[0-9a-f]{6}$/i.test(v.cor) ? v.cor : PADRAO.unidade.cor, brasao: b };
  }
  if (k === 'hierarquia') return { tipo: v.tipo === 'rodoviario' ? 'rodoviario' : 'area', n1: limpa(v.n1, 30) || 'Cia', n2: limpa(v.n2, 30) || 'Pelotão', n3: limpa(v.n3, 30) || 'Setor', local: limpa(v.local, 30) || 'Bairro', todos: limpa(v.todos, 40) || 'Toda a área' };
  if (k === 'indicadores') return lista(v, 30).map((x, i) => ({ id: limpa(x.id, 20) || 'i' + i, nome: limpa(x.nome, 60) || 'Indicador ' + (i + 1), um: limpa(x.um, 40), pl: limpa(x.pl, 40),
    cor: /^#[0-9a-f]{6}$/i.test(x.cor) ? x.cor : '#a92828', peso: Math.max(0.1, Math.min(10, Number(x.peso) || 1)), base: limpa(x.base, 30), ativo: x.ativo !== false,
    codigos: lista(x.codigos, 200).map(c => limpa(c, 20)), textos: lista(x.textos, 50).map(c => limpa(c, 80)), excluir: lista(x.excluir, 50).map(c => limpa(c, 80)), tipos: lista(x.tipos, 20).map(c => limpa(c, 40)) }));
  if (k === 'abrangencia' || k === 'setores') { const s = JSON.stringify(v || null); if (s.length > 3e6) throw new Erro('Área grande demais (simplifique o polígono).'); return JSON.parse(s); }
  if (k === 'parametros') return { raioM: Math.max(100, Math.min(10000, Number(v.raioM) || 500)), osrm: /^https:\/\/[\w.-]+(\/[\w./-]*)?$/.test(v.osrm || '') ? v.osrm.replace(/\/$/, '') : PADRAO.parametros.osrm };
  throw new Erro('Parte da configuração desconhecida.');
}

/* ---------------------------------------------------------------- sessão e acesso */
async function sessao(env, token, soAdmin) {
  const s = token && await q1(env, 'SELECT usuario, expira FROM sessoes WHERE token = ?', String(token));
  if (!s || s.expira < Date.now()) throw new Erro('Sessão expirada. Entre novamente.');
  let out;
  if (s.usuario === 'admin') out = { usuario: 'admin', nome: 'Administrador', papel: 'admin', escopo: { cia: '', pelotao: '', grupamento: '' } };
  else {
    const g = obj(await q1(env, 'SELECT dados FROM usuarios WHERE usuario = ?', s.usuario));
    if (!g || !g.ativo) { await run(env, 'DELETE FROM sessoes WHERE token = ?', token); throw new Erro('Acesso de gestor desativado pelo administrador.'); }
    out = { usuario: g.usuario, nome: g.nome, papel: 'gestor', escopo: { cia: g.cia, pelotao: g.pelotao, grupamento: g.grupamento }, gestor: g };
  }
  if (soAdmin && out.papel !== 'admin') throw new Erro('Somente o administrador pode fazer isso.');
  return out;
}
/** Código de acesso do efetivo (opcional): protege a base e o cartão quando a unidade define um PIN. */
async function confereAcesso(env, req, arg) {
  const ac = await cfgGet(env, 'acesso', {});
  if (!ac.hash) return;
  const pin = req.headers.get('X-Pin') || '';
  if (pin && iguais(await hashSenha(ac.salt, pin), ac.hash)) return;
  const tok = req.headers.get('X-Token') || (arg && arg.token);
  if (tok) { try { await sessao(env, tok); return; } catch (e) { /* cai no erro abaixo */ } }
  throw new Erro('PIN');
}
function dentro(fora, d) { return NIVEIS.every(k => !fora[k] || key(fora[k]) === key(d[k])); }
const escopoTxt = e => [e.cia, e.pelotao, e.grupamento].filter(Boolean).join(' · ') || 'toda a área';

/* ---------------------------------------------------------------- funções da API */
const F = {};

F.config = async env => configPublica(env);
F.configSalvar = async (env, a) => {
  await sessao(env, a.token, true);
  if (a.parte === 'acesso') {
    const pin = String(a.valor && a.valor.pin || '');
    if (!pin) { await cfgSet(env, 'acesso', {}); return { ok: true }; }
    if (!/^\d{4,8}$/.test(pin)) return { ok: false, motivo: 'O PIN do efetivo deve ter de 4 a 8 números.' };
    const salt = uid(16); await cfgSet(env, 'acesso', { salt, hash: await hashSenha(salt, pin) }); return { ok: true };
  }
  if (!PARTES.includes(a.parte) || a.parte === 'bases') return { ok: false, motivo: 'Parte inválida.' };
  await cfgSet(env, a.parte, validaParte(a.parte, a.valor || {}));
  if (a.parte === 'unidade' && a.icones) for (const t of ['192', '512']) {
    const d = String(a.icones[t] || ''), m = d.match(/^data:image\/png;base64,(.+)$/);
    if (m && m[1].length < 700000) await env.KV.put('icone:' + t, Uint8Array.from(atob(m[1]), c => c.charCodeAt(0)));
    else if (!a.valor.brasao) await env.KV.delete('icone:' + t);
  }
  return { ok: true };
};

F.gestaoStatus = async env => ({ adminDefinido: !!env.ADMIN_SENHA });
F.gestaoLogin = async (env, a) => {
  const usuario = key(a.usuario).replace(/\s/g, ''), senha = String(a.senha || '');
  if (!usuario || !senha) return { ok: false, motivo: 'Informe usuário e senha.' };
  const kf = 'login:' + usuario, f = await q1(env, 'SELECT n, ate FROM falhas WHERE chave = ?', kf);
  if (f && f.n >= LIM.TENTATIVAS && f.ate > Date.now()) return { ok: false, motivo: 'Muitas tentativas. Aguarde 15 minutos e tente de novo.' };
  const falhou = async () => {
    const n = f && f.ate > Date.now() ? f.n + 1 : 1;
    await run(env, 'INSERT INTO falhas (chave, n, ate) VALUES (?, ?, ?) ON CONFLICT(chave) DO UPDATE SET n = excluded.n, ate = excluded.ate', kf, n, Date.now() + LIM.BLOQUEIO_MS);
    return { ok: false, motivo: 'Usuário ou senha incorretos.' };
  };
  let sess;
  if (usuario === 'admin') {
    if (!env.ADMIN_SENHA) return { ok: false, motivo: 'A senha do administrador ainda não foi definida no Cloudflare (segredo ADMIN_SENHA do Worker).' };
    if (!iguais(await sha(senha), await sha(env.ADMIN_SENHA))) return falhou();
    sess = { usuario: 'admin', nome: 'Administrador', papel: 'admin', escopo: { cia: '', pelotao: '', grupamento: '' }, trocar: false };
  } else {
    const g = obj(await q1(env, 'SELECT dados FROM usuarios WHERE usuario = ?', usuario));
    if (!g || !g.ativo || !iguais(await hashSenha(g.salt, senha), g.hash)) return falhou();
    sess = { usuario: g.usuario, nome: g.nome, papel: 'gestor', escopo: { cia: g.cia, pelotao: g.pelotao, grupamento: g.grupamento }, trocar: !!g.trocar };
    g.ultimoAcesso = agora(env);
    await run(env, 'UPDATE usuarios SET dados = ? WHERE usuario = ?', JSON.stringify(g), g.usuario);
  }
  await run(env, 'DELETE FROM falhas WHERE chave = ?', kf);
  await run(env, 'DELETE FROM sessoes WHERE expira < ?', Date.now());
  const token = uid(32) + uid(32);
  await run(env, 'INSERT INTO sessoes (token, usuario, expira) VALUES (?, ?, ?)', token, sess.usuario, Date.now() + LIM.SESSAO_MS);
  return { ok: true, token, usuario: sess.usuario, nome: sess.nome, papel: sess.papel, escopo: sess.escopo, trocarSenha: sess.trocar };
};
F.gestaoSair = async (env, token) => { if (token) await run(env, 'DELETE FROM sessoes WHERE token = ?', String(token)); return { ok: true }; };
F.gestaoSessao = async (env, token) => {
  try { const s = await sessao(env, token); return { ok: true, usuario: s.usuario, nome: s.nome, papel: s.papel, escopo: s.escopo, trocarSenha: !!(s.gestor && s.gestor.trocar) }; }
  catch (e) { return { ok: false, motivo: e.message }; }
};
F.gestaoTrocarSenha = async (env, a) => {
  const s = await sessao(env, a.token), nova = String(a.nova || '');
  if (nova.length < 6) return { ok: false, motivo: 'A nova senha precisa ter pelo menos 6 caracteres.' };
  if (s.papel === 'admin') return { ok: false, motivo: 'A senha do administrador é o segredo ADMIN_SENHA do Worker, trocado no painel do Cloudflare.' };
  const g = s.gestor;
  if (!iguais(await hashSenha(g.salt, String(a.atual || '')), g.hash)) return { ok: false, motivo: 'Senha atual incorreta.' };
  g.salt = uid(16); g.hash = await hashSenha(g.salt, nova); g.trocar = false;
  await run(env, 'UPDATE usuarios SET dados = ? WHERE usuario = ?', JSON.stringify(g), g.usuario);
  return { ok: true };
};
F.gestaoListarGestores = async (env, token) => {
  await sessao(env, token, true);
  return (await qa(env, 'SELECT dados FROM usuarios ORDER BY usuario')).map(obj).map(g => ({ usuario: g.usuario, nome: g.nome, cia: g.cia, pelotao: g.pelotao,
    grupamento: g.grupamento, ativo: !!g.ativo, trocarSenha: !!g.trocar, criadoEm: g.criadoEm, ultimoAcesso: g.ultimoAcesso || '' }));
};
F.gestaoSalvarGestor = async (env, a) => {
  await sessao(env, a.token, true);
  const d = a.gestor || {}, usuario = key(d.usuario).replace(/[^a-z0-9._-]/g, '');
  if (!usuario || usuario.length < 3) return { ok: false, motivo: 'Usuário inválido: use ao menos 3 letras ou números, sem espaços.' };
  if (usuario === 'admin') return { ok: false, motivo: 'O usuário "admin" é reservado ao administrador.' };
  const nome = limpa(d.nome, 80); if (!nome) return { ok: false, motivo: 'Informe o nome do gestor.' };
  let g = obj(await q1(env, 'SELECT dados FROM usuarios WHERE usuario = ?', usuario));
  if (d.novo && g) return { ok: false, motivo: 'Já existe um gestor com o usuário "' + usuario + '".' };
  if (!g) { if (!d.senha || String(d.senha).length < 6) return { ok: false, motivo: 'Defina uma senha provisória com pelo menos 6 caracteres.' }; g = { usuario, criadoEm: agora(env) }; }
  Object.assign(g, { nome, cia: limpa(d.cia), pelotao: limpa(d.pelotao), grupamento: limpa(d.grupamento), ativo: d.ativo !== false });
  if (d.senha) { if (String(d.senha).length < 6) return { ok: false, motivo: 'A senha precisa ter pelo menos 6 caracteres.' }; g.salt = uid(16); g.hash = await hashSenha(g.salt, String(d.senha)); g.trocar = true; }
  await run(env, 'INSERT INTO usuarios (usuario, dados) VALUES (?, ?) ON CONFLICT(usuario) DO UPDATE SET dados = excluded.dados', usuario, JSON.stringify(g));
  return { ok: true };
};
F.gestaoExcluirGestor = async (env, a) => { await sessao(env, a.token, true); await run(env, 'DELETE FROM usuarios WHERE usuario = ?', String(a.usuario || '')); return { ok: true }; };

/* ---------- planos do gestor (mesmas regras do projeto original) ---------- */
const isoDate = s => { const p = String(s).split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); };
const isoStr = d => d.toISOString().slice(0, 10);
function addMeses(ini, m) { const d = isoDate(ini), dia = d.getUTCDate(), alvo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, 1));
  const ult = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate(); alvo.setUTCDate(dia > ult ? ult : dia - 1); return isoStr(alvo); }
function dataFim(rep, ini, fim) { if (rep === 'semana') { const d = isoDate(ini); d.setUTCDate(d.getUTCDate() + 6); return isoStr(d); }
  if (rep === 'mes') return addMeses(ini, 1); if (rep === 'ano') return addMeses(ini, 12); if (rep === 'periodo') return fim; return ini; }
function vigente(p, dia) { if (!p.ativo || dia < p.dataIni || dia > p.dataFim) return false; return (p.diasSemana || '0123456').indexOf(String(isoDate(dia).getUTCDay())) >= 0; }
const todosPlanos = async env => (await qa(env, 'SELECT dados FROM planos')).map(obj);

F.gestaoListarPlanos = async (env, token) => { const s = await sessao(env, token); return { hoje: hoje(env), planos: (await todosPlanos(env)).filter(p => dentro(s.escopo, p)) }; };
F.gestaoSalvarPlano = async (env, a) => {
  const s = await sessao(env, a.token), d = a.plano || {};
  const esc = { cia: limpa(d.cia), pelotao: limpa(d.pelotao), grupamento: limpa(d.grupamento), cidade: limpa(d.cidade) };
  if (!dentro(s.escopo, esc)) return { ok: false, motivo: 'Este plano está fora da sua área (' + escopoTxt(s.escopo) + '). Ajuste os filtros.' };
  if (!isoOk(d.dataIni)) return { ok: false, motivo: 'Informe a data inicial.' };
  const rep = ['dia', 'semana', 'mes', 'ano', 'periodo'].includes(d.repeticao) ? d.repeticao : 'dia';
  if (rep === 'periodo' && (!isoOk(d.dataFim) || d.dataFim < d.dataIni)) return { ok: false, motivo: 'A data final precisa ser igual ou posterior à inicial.' };
  const fim = dataFim(rep, d.dataIni, d.dataFim);
  if (fim > addMeses(d.dataIni, 24)) return { ok: false, motivo: 'O período máximo de um plano é de 2 anos.' };
  const dias = rep === 'dia' ? '0123456' : String(d.diasSemana || '0123456').replace(/[^0-6]/g, '');
  if (!dias) return { ok: false, motivo: 'Marque pelo menos um dia da semana.' };
  const pontos = (d.pontos || []).slice(0, LIM.MAX_PONTOS).map(p => ({ lat: round(Number(p.lat), 6), lng: round(Number(p.lng), 6), nome: limpa(p.nome, 80),
    tipo: p.tipo === 'passagem' ? 'passagem' : 'base', operacao: limpa(p.operacao, 160), hIni: horaOk(p.hIni) ? p.hIni : '', hFim: horaOk(p.hFim) ? p.hFim : '', cidade: limpa(p.cidade, 60) }))
    .filter(p => isFinite(p.lat) && isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180);
  if (!pontos.length) return { ok: false, motivo: 'Inclua pelo menos um ponto na rota.' };
  const todos = await todosPlanos(env);
  let p = d.id ? todos.find(x => x.id === d.id) : null;
  if (d.id && !p) return { ok: false, motivo: 'Plano não encontrado (pode ter sido excluído).' };
  if (p && !dentro(s.escopo, p)) return { ok: false, motivo: 'Você não pode alterar planos de outra área.' };
  if (!p) p = { id: uid(8), criadoEm: agora(env) };
  Object.assign(p, esc, { titulo: limpa(d.titulo, 100) || 'Rota do gestor', dataIni: d.dataIni, dataFim: fim, repeticao: rep, diasSemana: dias, pontos,
    orientacoes: limpa(d.orientacoes, 1000), autor: s.usuario, autorNome: s.nome, atualizadoEm: agora(env), ativo: d.ativo !== false });
  await run(env, 'INSERT INTO planos (id, dados, data_ini, data_fim) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET dados = excluded.dados, data_ini = excluded.data_ini, data_fim = excluded.data_fim',
    p.id, JSON.stringify(p), p.dataIni, p.dataFim);
  const conflitos = todos.filter(o => o.id !== p.id && o.ativo && NIVEIS.concat(['cidade']).every(k => key(o[k]) === key(p[k])) && o.dataIni <= p.dataFim && o.dataFim >= p.dataIni)
    .map(o => o.titulo + ' (' + o.dataIni + ' a ' + o.dataFim + ')');
  return { ok: true, id: p.id, dataFim: fim, conflitos, semOperacao: pontos.filter(x => x.tipo === 'base' && !x.operacao).length };
};
F.gestaoExcluirPlano = async (env, a) => {
  const s = await sessao(env, a.token), p = obj(await q1(env, 'SELECT dados FROM planos WHERE id = ?', String(a.id || '')));
  if (!p) return { ok: false, motivo: 'Plano não encontrado.' };
  if (!dentro(s.escopo, p)) return { ok: false, motivo: 'Você não pode excluir planos de outra área.' };
  await run(env, 'DELETE FROM planos WHERE id = ?', p.id); return { ok: true };
};
F.gestaoAtivarPlano = async (env, a) => {
  const s = await sessao(env, a.token), p = obj(await q1(env, 'SELECT dados FROM planos WHERE id = ?', String(a.id || '')));
  if (!p || !dentro(s.escopo, p)) return { ok: false, motivo: 'Plano não encontrado.' };
  p.ativo = !!a.ativo; p.atualizadoEm = agora(env);
  await run(env, 'UPDATE planos SET dados = ? WHERE id = ?', JSON.stringify(p), p.id); return { ok: true };
};
F.planoDoDia = async (env, a) => {
  const dia = isoOk(a.data) ? a.data : hoje(env), sel = { cia: a.cia || '', pelotao: a.pelotao || '', grupamento: a.grupamento || '', cidade: a.cidade || '' };
  const ks = NIVEIS.concat(['cidade']);
  const c = (await todosPlanos(env)).filter(p => vigente(p, dia) && ks.every(k => !p[k] || key(p[k]) === key(sel[k])));
  const esp = p => ks.filter(k => p[k]).length;
  c.sort((x, y) => (esp(y) - esp(x)) || (y.atualizadoEm > x.atualizadoEm ? 1 : y.atualizadoEm < x.atualizadoEm ? -1 : 0));
  return { data: dia, hoje: hoje(env), plano: c[0] || null, outros: Math.max(0, c.length - 1) };
};
F.gestaoBuscarEndereco = async (env, a) => {
  await sessao(env, a.token);
  const txt = limpa(a.texto, 150); if (!txt) return { ok: false, motivo: 'Digite um endereço ou local.' };
  const ab = await cfgGet(env, 'abrangencia', PADRAO.abrangencia), mun = ab.municipio && ab.municipio.nome ? ', ' + ab.municipio.nome : '';
  const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=br&accept-language=pt-BR&q=' + encodeURIComponent(txt + mun),
    { headers: { 'User-Agent': 'PoliciamentoPreditivo/1.0 (Cloudflare Worker)' } });
  if (!r.ok) return { ok: false, motivo: 'Busca de endereço indisponível (HTTP ' + r.status + ').' };
  const j = await r.json();
  if (!j.length) return { ok: false, motivo: 'Endereço não encontrado.' };
  return { ok: true, resultados: j.map(x => ({ nome: x.display_name, lat: Number(x.lat), lng: Number(x.lon) })) };
};

/* ---------- execução do cartão programa (GPS, acompanhamento, auditoria) ---------- */
function validaParada(ref, x) {
  if (!ref || !['ok', 'parcial', 'no'].includes(x.st)) return x;
  const gp = x.gp, dist = gp ? Math.round(distM([gp[0], gp[1]], [ref.la, ref.lo])) : null;
  if (dist === null || dist > LIM.TOL_CHEGADA_M || gp[2] > LIM.TOL_PRECISAO_M) {
    x.st = 'nc'; x.inv = dist === null ? 'sem posição GPS na chegada' : dist > LIM.TOL_CHEGADA_M ? 'GPS a ' + dist + ' m do ponto' : 'GPS impreciso (±' + gp[2] + ' m)';
  } else { x.d = dist; delete x.inv; }
  return x;
}
const liveGet = async (env, id) => obj(await q1(env, 'SELECT dados FROM live WHERE id = ?', id));
const livePut = (env, lv) => run(env, 'INSERT INTO live (id, dados, t, fim) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET dados = excluded.dados, t = excluded.t, fim = excluded.fim',
  lv.id, JSON.stringify(lv), lv.t, lv.fim ? 1 : 0);
const execGet = async (env, id) => obj(await q1(env, 'SELECT dados FROM execucoes WHERE id = ?', id));
const execPut = (env, o) => run(env, 'INSERT INTO execucoes (id, data, dados) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET dados = excluded.dados', o.id, o.data, JSON.stringify(o));
const execId = s => String(s || '').replace(/[^a-f0-9]/g, '').slice(0, 12);

F.execIniciar = async (env, d) => {
  const viatura = limpa(d.viatura, 30), resp = limpa(d.responsavel, 60);
  if (!viatura || !resp) return { ok: false, motivo: 'Informe a viatura e o responsável.' };
  const paradas = (d.paradas || []).slice(0, LIM.MAX_PARADAS).map(p => ({ n: limpa(p.n, 80), la: round(Number(p.la), 5), lo: round(Number(p.lo), 5), tp: ['b', 'p', 'o'].includes(p.tp) ? p.tp : 'p',
    hi: horaOk(p.hi) ? p.hi : '', hf: horaOk(p.hf) ? p.hf : '', pm: Math.max(0, Math.min(720, Math.round(Number(p.pm) || 0))), pc: horaOk(p.pc) ? p.pc : '', st: 'pend', c: '', s: '', d: 0, m: '' }))
    .filter(p => isFinite(p.la) && isFinite(p.lo) && Math.abs(p.la) <= 90 && Math.abs(p.lo) <= 180);
  if (!paradas.length) return { ok: false, motivo: 'Rota sem pontos.' };
  const id = uid(12), r = relogio(env), now = Date.now();
  const row = { id, data: r.data, inicio: r.hora, fim: '', status: 'em andamento', viatura, responsavel: resp, cia: limpa(d.cia), pelotao: limpa(d.pelotao), grupamento: limpa(d.grupamento),
    cidade: limpa(d.cidade), fonte: d.fonte === 'gestor' ? 'gestor' : 'sistema', plano_id: limpa(d.planoId, 20), titulo: limpa(d.titulo, 100), n_pontos: paradas.length,
    cumpridos: 0, parciais: 0, atraso_med_min: '', km: 0, paradas: JSON.stringify(paradas), trilha: '', atualizado: agora(env) };
  await execPut(env, row);
  const live = { id, v: viatura, r: resp, cia: row.cia, pelotao: row.pelotao, grupamento: row.grupamento, cidade: row.cidade, fonte: row.fonte, titulo: row.titulo,
    data: row.data, inicio: row.inicio, t0: now, t: now, pos: null, atraso: null, km: 0, paradas,
    cand: (d.cand || []).slice(0, 40).map(c => ({ n: limpa(c.n, 80), la: round(Number(c.la), 5), lo: round(Number(c.lo), 5), b: Math.max(0, Number(c.b) || 0),
      rr: Math.max(0.5, Math.min(4, Number(c.rr) || 1)), r: Math.max(0, Math.min(9, Math.round(Number(c.r) || 0))) })).filter(c => isFinite(c.la) && isFinite(c.lo)),
    regs: (d.regs || []).slice(0, 8).map(p => [round(Number(p[0]), 3), round(Number(p[1]), 3)]).filter(p => isFinite(p[0]) && isFinite(p[1])) };
  await livePut(env, live);
  return { ok: true, id, data: row.data, inicio: row.inicio };
};
F.execAtualizar = async (env, d) => {
  const id = execId(d.id); if (!id) return { ok: false, motivo: 'Execução inválida.' };
  const now = Date.now();
  const st = (d.paradas || []).slice(0, LIM.MAX_PARADAS).map(p => {
    const x = { st: ['ok', 'parcial', 'pend', 'nao', 'no', 'nc'].includes(p.st) ? p.st : 'pend', c: horaOk(p.c) ? p.c : '', s: horaOk(p.s) ? p.s : '',
      d: Math.max(0, Math.min(99999, Math.round(Number(p.d) || 0))), m: ['g', 'b', 'j'].includes(p.m) ? p.m : '', pr: Math.max(0, Math.min(1440, Math.round(Number(p.pr) || 0))) };
    if (Array.isArray(p.gp) && isFinite(Number(p.gp[0])) && isFinite(Number(p.gp[1]))) x.gp = [round(Number(p.gp[0]), 5), round(Number(p.gp[1]), 5), Math.round(Number(p.gp[2]) || 9999)];
    if (p.j) x.j = limpa(p.j, 200);
    return x;
  });
  const atraso = d.atraso === null || d.atraso === undefined || !isFinite(Number(d.atraso)) ? null : Math.round(Number(d.atraso));
  const km = round(Math.max(0, Math.min(2000, Number(d.km) || 0)), 1);
  const live = await liveGet(env, id);
  if (live) {
    live.t = now; live.atraso = atraso; live.km = km;
    if (d.pos && isFinite(Number(d.pos[0])) && isFinite(Number(d.pos[1]))) live.pos = [round(Number(d.pos[0]), 5), round(Number(d.pos[1]), 5), Math.round(Number(d.pos[2]) || 0)];
    st.forEach((x, i) => { if (live.paradas[i]) Object.assign(live.paradas[i], validaParada(live.paradas[i], Object.assign({}, x))); });
    if (d.fim) { live.fim = true; if (live.desvio) await desvioFinalizar(env, live, d.trilhaT, live.desvio.desde); }
    await livePut(env, live);
  }
  const o = await execGet(env, id);
  if (!o) return { ok: false, motivo: 'Execução não encontrada.' };
  let paradas = []; try { paradas = JSON.parse(o.paradas || '[]'); } catch (e) { paradas = []; }
  st.forEach((x, i) => { if (paradas[i]) { const v = validaParada(paradas[i], Object.assign({}, x)); if (!v.inv) delete paradas[i].inv; Object.assign(paradas[i], v); } });
  const novo = JSON.stringify(paradas);
  if (d.fim || d.trilha || novo !== o.paradas || atraso !== null) {
    o.paradas = novo; o.cumpridos = paradas.filter(p => p.st === 'ok').length; o.parciais = paradas.filter(p => p.st === 'parcial').length;
    if (atraso !== null) o.atraso_med_min = atraso;
    o.km = km;
    if (d.trilha) o.trilha = String(d.trilha).replace(/[^\x20-\x7e]/g, '').slice(0, LIM.MAX_TRILHA);
    if (d.fim) { o.fim = relogio(env).hora; o.status = 'encerrada'; }
    o.atualizado = agora(env);
    await execPut(env, o);
  }
  if (live && live.ordem && !live.ordem.resp && !d.fim) return { ok: true, ordem: live.ordem };
  return { ok: true, desvio: !!(live && live.desvio && !d.fim) };
};
F.execAtivas = async (env, token) => {
  const s = await sessao(env, token), now = Date.now();
  const out = (await qa(env, 'SELECT dados FROM live WHERE fim = 0 AND t > ?', now - 16 * 3600e3)).map(obj).filter(v => dentro(s.escopo, v));
  out.forEach(v => { v.semSinalMin = Math.round((now - v.t) / 60000); delete v.cand; delete v.regs; });
  out.sort((a, b) => ((a.cia || '') + a.v).localeCompare((b.cia || '') + b.v));
  return { agora: agora(env), ativas: out };
};
F.execListar = async (env, a) => {
  const s = await sessao(env, a.token), de = isoOk(a.de) ? a.de : hoje(env), ate = isoOk(a.ate) ? a.ate : hoje(env);
  if (ate < de) return { ok: false, motivo: 'A data final é anterior à inicial.' };
  let rows = (await qa(env, 'SELECT dados FROM execucoes WHERE data >= ? AND data <= ? ORDER BY data, id', de, ate)).map(obj).filter(o => dentro(s.escopo, o));
  const limite = 3000, total = rows.length;
  rows = rows.slice(-limite).map(o => { delete o.trilha; return o; });
  return { ok: true, de, ate, total, linhas: rows, truncado: total > limite };
};
F.execDetalhe = async (env, a) => {
  const s = await sessao(env, a.token), o = await execGet(env, execId(a.id));
  if (!o || !dentro(s.escopo, o)) return { ok: false, motivo: 'Execução não encontrada.' };
  return { ok: true, exec: o };
};

/* ---------- rota dinâmica: propostas, ordem ao efetivo e relatório de desvio ---------- */
const propGet = async (env, id) => obj(await q1(env, 'SELECT dados FROM propostas WHERE id = ?', id));
const propPut = (env, p) => { p.atualizado = agora(env); return run(env, 'INSERT INTO propostas (id, exec_id, status, criado_em, dados) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, dados = excluded.dados',
  p.id, p.exec, p.status, p.criado, JSON.stringify(p)); };
async function chuvaProxima(env, pts) {
  const out = [];
  for (const p of pts.slice(0, 8)) {
    const k = 'chuva:' + p[0].toFixed(2) + ',' + p[1].toFixed(2), c = await env.KV.get(k);
    if (c !== null) { out.push(Number(c)); continue; }
    let v = 0;
    try {
      const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + p[0].toFixed(3) + '&longitude=' + p[1].toFixed(3) + '&hourly=precipitation_probability,precipitation&forecast_hours=3&timezone=auto');
      const h = (await r.json()).hourly || {}, pr = h.precipitation_probability || [], mm = h.precipitation || [];
      for (let i = 0; i < 3; i++) v = Math.max(v, pr[i] != null ? pr[i] / 100 : 0, mm[i] >= 0.5 ? 0.9 : 0);
    } catch (e) { v = 0; }
    await env.KV.put(k, String(v), { expirationTtl: 900 });
    out.push(v);
  }
  return out;
}
async function monitorarRotas(env) {
  await schema(env);
  const now = Date.now();
  const vivos = (await qa(env, 'SELECT dados FROM live WHERE fim = 0 AND t > ?', now - 30 * 60000)).map(obj).filter(v => v.pos && (v.cand || []).length);
  const todas = (await qa(env, "SELECT dados FROM propostas WHERE criado_em >= ?", relogio(env, new Date(now - 864e5)).data)).map(obj);
  for (const p of todas) if (p.status === 'pendente' && now - p.criadoMs > PROP.EXPIRA_MIN * 60000) { p.status = 'expirada'; await propPut(env, p); }
  let n = 0;
  for (const v of vivos) {
    const minhas = todas.filter(p => p.exec === v.id);
    if (minhas.some(p => p.status === 'pendente') || (v.ordem && !v.ordem.resp)) continue;
    const ultima = Math.max(0, ...minhas.map(p => p.decididoMs || p.criadoMs || 0));
    if (ultima && now - ultima < PROP.RESFRIAR_MIN * 60000) continue;
    const pend = v.paradas.map((q, i) => Object.assign({ idx: i }, q)).filter(q => q.st === 'pend');
    if (!pend.length) continue;
    const chuva = await chuvaProxima(env, (v.regs || []).length ? v.regs : [v.pos]);
    const pReg = r => chuva[Math.max(0, Math.min(chuva.length - 1, r || 0))] || 0;
    const risco = c => c.b * (1 + pReg(c.r) * ((c.rr || 1) - 1));
    const perto = (a, b, m) => distM([a.la, a.lo], [b.la, b.lo]) <= m;
    const med = v.cand.map(c => c.b).sort((a, b) => a - b)[Math.floor(v.cand.length / 2)] || 1;
    pend.forEach(q => { const c = v.cand.filter(c => perto(c, q, 600)).sort((a, b) => risco(b) - risco(a))[0]; q.risco = c ? risco(c) : med; });
    const livres = v.cand.filter(c => !v.paradas.some(q => perto(c, q, 1500)) && distM([c.la, c.lo], [v.pos[0], v.pos[1]]) <= PROP.RAIO_KM * 1000).sort((a, b) => risco(b) - risco(a));
    if (!livres.length) continue;
    const c = livres[0], fraca = pend.slice().sort((a, b) => a.risco - b.risco)[0], pc = pReg(c.r);
    if (!(pc >= PROP.CHUVA_P && (c.rr || 1) >= 1.3 && risco(c) >= PROP.GANHO * fraca.risco)) continue;
    const p = { id: uid(10), criado: agora(env), criadoMs: now, exec: v.id, viatura: v.v, responsavel: v.r, cia: v.cia, pelotao: v.pelotao, grupamento: v.grupamento, cidade: v.cidade,
      gatilho: 'chuva', status: 'pendente',
      motivo: 'Chuva prevista nas próximas 3 h (' + Math.round(pc * 100) + '%) em “' + c.n + '”, onde há ' + c.rr.toFixed(1) + '× mais registros com chuva. Risco agora ' + (risco(c) / Math.max(1e-6, fraca.risco)).toFixed(1) + '× o de “' + fraca.n + '”.',
      proposta: { sai: { idx: fraca.idx, n: fraca.n, la: fraca.la, lo: fraca.lo, hi: fraca.hi || '', hf: fraca.hf || '' }, entra: { n: c.n, la: c.la, lo: c.lo, rr: c.rr || 1, b: c.b },
        pos: v.pos, paradas: v.paradas.map(q => ({ n: q.n, la: q.la, lo: q.lo, st: q.st })) } };
    await propPut(env, p); n++;
  }
  return { propostas: n };
}
F.propostasListar = async (env, token) => {
  const s = await sessao(env, token), lim = relogio(env, new Date(Date.now() - 7 * 864e5)).data;
  const ps = (await qa(env, "SELECT dados FROM propostas WHERE status = 'pendente' OR criado_em >= ?", lim)).map(obj).filter(p => dentro(s.escopo, p));
  ps.sort((a, b) => (a.status === 'pendente' ? 0 : 1) - (b.status === 'pendente' ? 0 : 1) || (a.criado < b.criado ? 1 : -1));
  return { agora: agora(env), propostas: ps.slice(0, 200), pendentes: ps.filter(p => p.status === 'pendente').length };
};
F.propostasPendentes = async (env, token) => {
  const s = await sessao(env, token);
  const ps = (await qa(env, "SELECT dados FROM propostas WHERE status IN ('pendente', 'desvio concluído')")).map(obj).filter(p => dentro(s.escopo, p));
  const pend = ps.filter(p => p.status === 'pendente');
  return { n: pend.length, ultima: pend[pend.length - 1] || null, relatorios: ps.filter(p => p.status === 'desvio concluído' && !p.obs).length };
};
F.propostaDecidir = async (env, a) => {
  const s = await sessao(env, a.token), p = await propGet(env, String(a.id || ''));
  if (!p || !dentro(s.escopo, p)) return { ok: false, motivo: 'Proposta não encontrada.' };
  if (p.status !== 'pendente') return { ok: false, motivo: 'Esta proposta já foi ' + p.status + '.' };
  const lv = await liveGet(env, p.exec);
  if (a.aprovar && (!lv || lv.fim)) { p.status = 'expirada'; await propPut(env, p); return { ok: false, motivo: 'O patrulhamento já foi encerrado.' }; }
  p.status = a.aprovar ? 'aprovada' : 'recusada'; p.decididoPor = s.nome; p.decididoEm = agora(env); p.decididoMs = Date.now(); p.obs = limpa(a.obs, 300);
  await propPut(env, p);
  if (a.aprovar) { lv.ordem = { prop: p.id, motivo: p.motivo, obs: p.obs, por: s.nome, sai: p.proposta.sai, entra: p.proposta.entra }; await livePut(env, lv); }
  return { ok: true };
};
F.propostaVisto = async (env, a) => {
  const s = await sessao(env, a.token), p = await propGet(env, String(a.id || ''));
  if (!p || !dentro(s.escopo, p)) return { ok: false };
  p.obs = limpa(a.obs, 300) || ('lido por ' + s.nome); await propPut(env, p); return { ok: true };
};
F.execResponderOrdem = async (env, d) => {
  const id = execId(d.id), lv = await liveGet(env, id);
  if (!lv || !lv.ordem || lv.ordem.prop !== d.prop) return { ok: false, motivo: 'Não há mudança de rota pendente.' };
  const aceita = !!d.aceita, just = limpa(d.justificativa, 500);
  if (!aceita && just.length < 10) return { ok: false, motivo: 'Descreva a justificativa (mínimo 10 caracteres).' };
  const o = lv.ordem; o.resp = aceita ? 'aceita' : 'recusada';
  let nova = null;
  if (aceita && o.sai && lv.paradas[o.sai.idx] && lv.paradas[o.sai.idx].st === 'pend') {
    nova = { n: limpa(o.entra.n, 80), la: round(Number(o.entra.la), 5), lo: round(Number(o.entra.lo), 5), tp: 'o', hi: '', hf: '', pm: lv.paradas[o.sai.idx].pm || 30, pc: '', st: 'pend', c: '', s: '', d: 0, m: '', mud: o.prop };
    lv.paradas[o.sai.idx] = nova;
    const ex = await execGet(env, id);
    if (ex) { let ps = []; try { ps = JSON.parse(ex.paradas || '[]'); } catch (e) {}
      if (ps[o.sai.idx]) { ps[o.sai.idx] = Object.assign({ antes: ps[o.sai.idx].n }, nova); ex.paradas = JSON.stringify(ps); ex.atualizado = agora(env); await execPut(env, ex); } }
  }
  if (!aceita) lv.desvio = { prop: o.prop, desde: Date.now() };
  await livePut(env, lv);
  const p = await propGet(env, o.prop);
  if (p) { p.resposta = aceita ? 'aceita' : 'desvio justificado'; p.justificativa = just; p.respondidoEm = agora(env); p.status = aceita ? 'cumprindo' : 'em desvio'; await propPut(env, p); }
  return { ok: true, nova, idx: o.sai ? o.sai.idx : null };
};
function relatorioDesvio(env, trilhaT, t0) {
  const pts = (trilhaT || []).filter(p => isFinite(p[0]) && isFinite(p[1]) && isFinite(p[2])).slice(0, 3000);
  let km = 0; for (let i = 1; i < pts.length; i++) { const d = distM(pts[i - 1], pts[i]); if (d < 5000) km += d; }
  const paradas = []; let i = 0;
  while (i < pts.length) {
    let j = i; while (j + 1 < pts.length && distM(pts[i], pts[j + 1]) <= 150) j++;
    const dur = pts[j][2] - pts[i][2];
    if (dur >= 5) { const sl = pts.slice(i, j + 1); paradas.push({ la: round(sl.reduce((a, p) => a + p[0], 0) / sl.length, 5), lo: round(sl.reduce((a, p) => a + p[1], 0) / sl.length, 5),
      chegada: hhmm(env, t0 + pts[i][2] * 60000), saida: hhmm(env, t0 + pts[j][2] * 60000), min: Math.round(dur) }); i = j + 1; } else i++;
  }
  const dur = pts.length ? pts[pts.length - 1][2] - pts[0][2] : 0;
  return { km: round(km / 1000, 1), minutos: Math.round(dur), inicio: pts.length ? hhmm(env, t0 + pts[0][2] * 60000) : '', fim: pts.length ? hhmm(env, t0 + pts[pts.length - 1][2] * 60000) : '',
    paradas: paradas.slice(0, 60), trilha: pts.filter((p, k) => k % Math.max(1, Math.ceil(pts.length / 800)) === 0).map(p => [round(p[0], 5), round(p[1], 5), Math.round(p[2])]) };
}
async function desvioFinalizar(env, lv, trilhaT, t0) {
  const p = await propGet(env, lv.desvio.prop); if (!p) return;
  p.relatorio = relatorioDesvio(env, trilhaT, t0 || lv.desvio.desde); p.status = 'desvio concluído'; await propPut(env, p);
}

/* ---------- bases de ocorrências (KV) ---------- */
async function baseEnviar(env, req) {
  const u = new URL(req.url), s = await sessao(env, req.headers.get('X-Token'), true);
  const id = (u.searchParams.get('id') || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 30);
  if (!id) return J({ ok: false, motivo: 'Identificador da base inválido.' }, 400);
  const corpo = await req.arrayBuffer();
  if (!corpo.byteLength) return J({ ok: false, motivo: 'Arquivo vazio.' }, 400);
  if (corpo.byteLength > LIM.BASE_MAX) return J({ ok: false, motivo: 'Base grande demais (' + Math.round(corpo.byteLength / 1048576) + ' MB comprimida; máximo 24 MB). Envie um período menor ou menos colunas.' }, 413);
  let meta = {}; try { meta = JSON.parse(decodeURIComponent(req.headers.get('X-Meta') || '%7B%7D')); } catch (e) { meta = {}; }
  const versao = Date.now().toString(36);
  await env.KV.put('base:' + id, corpo, { metadata: { versao } });
  const bases = (await cfgGet(env, 'bases', [])).filter(b => b.id !== id);
  bases.push({ id, nome: limpa(meta.nome, 60) || id, linhas: Math.max(0, Number(meta.linhas) || 0), periodo: limpa(meta.periodo, 40), colunas: (meta.colunas || []).slice(0, 40).map(c => limpa(c, 40)),
    bytes: corpo.byteLength, versao, enviadoEm: agora(env), por: s.nome });
  await cfgSet(env, 'bases', bases);
  return J({ ok: true, versao, bases });
}
async function baseBaixar(env, req, id) {
  await confereAcesso(env, req);
  const r = await env.KV.getWithMetadata('base:' + id, { type: 'stream' });
  if (!r.value) return J({ ok: false, motivo: 'Base não encontrada.' }, 404);
  return new Response(r.value, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=0', 'X-Versao': (r.metadata && r.metadata.versao) || '' } });
}
F.baseExcluir = async (env, a) => {
  await sessao(env, a.token, true);
  const id = String(a.id || '');
  await env.KV.delete('base:' + id);
  await cfgSet(env, 'bases', (await cfgGet(env, 'bases', [])).filter(b => b.id !== id));
  return { ok: true };
};

/* ---------- app instalável: manifesto e ícones com o nome e o brasão da unidade ---------- */
async function manifesto(env) {
  const u = await cfgGet(env, 'unidade', PADRAO.unidade), tem = !!(await env.KV.get('icone:192', { type: 'stream' }));
  const ic = tem ? '/icones/' : '/icones/padrao-';
  return new Response(JSON.stringify({ name: (u.sigla ? u.sigla + ' — ' : '') + 'Policiamento Preditivo', short_name: u.sigla || 'Preditivo', description: u.nome,
    lang: 'pt-BR', start_url: '/', scope: '/', display: 'standalone', background_color: '#0f172a', theme_color: '#0f172a',
    icons: [{ src: ic + '192.png', sizes: '192x192', type: 'image/png' }, { src: ic + '512.png', sizes: '512x512', type: 'image/png' }, { src: ic + '512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }] }),
  { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache' } });
}
async function icone(env, req, nome) {
  const m = nome.match(/^(padrao-)?(192|512)\.png$/);
  if (!m) return new Response('não encontrado', { status: 404 });
  if (!m[1]) { const b = await env.KV.get('icone:' + m[2], { type: 'stream' }); if (b) return new Response(b, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' } }); }
  return env.ASSETS.fetch(new Request(new URL('/icone-' + m[2] + '.png', req.url)));
}

/* ---------------------------------------------------------------- roteamento */
const PUBLICAS = new Set(['config', 'gestaoStatus', 'gestaoLogin', 'gestaoSair', 'gestaoSessao']);
const EFETIVO = new Set(['planoDoDia', 'execIniciar', 'execAtualizar', 'execResponderOrdem']);
export default {
  async fetch(req, env) {
    const u = new URL(req.url), p = u.pathname;
    try {
      if (p === '/manifest.webmanifest') { await schema(env); return manifesto(env); }
      if (p.startsWith('/icones/')) return icone(env, req, p.slice(8));
      if (!p.startsWith('/api')) return env.ASSETS.fetch(req);
      await schema(env);
      if (p === '/api/base' && req.method === 'POST') return await baseEnviar(env, req);
      if (p.startsWith('/api/base/') && req.method === 'GET') return await baseBaixar(env, req, p.slice(10).replace(/[^a-z0-9_-]/gi, ''));
      if (p === '/api' && req.method === 'POST') {
        const corpo = await req.text();
        if (corpo.length > 2e6) return J({ ok: false, e: 'Requisição grande demais.' }, 413);
        const { fn, arg } = JSON.parse(corpo || '{}');
        const f = Object.prototype.hasOwnProperty.call(F, fn) ? F[fn] : null;
        if (!f) return J({ ok: false, e: 'Função não disponível: ' + String(fn).slice(0, 40) }, 404);
        if (EFETIVO.has(fn)) await confereAcesso(env, req, arg);
        const v = await f(env, arg == null ? {} : arg, req);
        return J({ ok: true, v: v === undefined ? null : v });
      }
      return J({ ok: false, e: 'Rota inexistente.' }, 404);
    } catch (e) {
      if (e instanceof Erro) return J({ ok: false, e: e.message }, e.message === 'PIN' ? 401 : 200);
      return J({ ok: false, e: 'Erro no servidor: ' + (e && e.message || e) }, 500);
    }
  },
  async scheduled(evt, env, ctx) { ctx.waitUntil(monitorarRotas(env)); }
};
export { monitorarRotas };
