/**
 * Rota Preventiva | Estado-Maior do CPE / PMRv (PMMG)
 *
 * Origem dos dados
 *  - ARTICULACAO: frações (Cia / Pelotão / Grupamento), código de cada fração e
 *    municípios (sede e área de responsabilidade). O cruzamento pelo código
 *    define TODAS as cidades atendidas por cada fração.
 *  - STV: registros georreferenciados (latitude/longitude, data/hora, rodovia...).
 *  - Demais abas: lidas se tiverem RPM/Cia/Pel/Gp/Município (cabeçalho ou conteúdo).
 *  - BLOQUEIOS / ALERTAS (opcional) e feed Waze for Cities (opcional): interdições,
 *    acidentes e congestionamentos exibidos no mapa.
 *
 * Nomes na interface: apenas "01ª RPM", "01ª Cia PMRv", "01º Pelotão",
 * "01º Grupamento" e nomes de municípios. Códigos, "Sim/Não" e erros de célula
 * ("#######", "#N/A", "#REF!") nunca aparecem.
 */

function doGet(e) {
  // ?pagina=tutorial abre o manual (arquivo Tutorial.html); sem parâmetro, o aplicativo.
  const tutorial = e && e.parameter && String(e.parameter.pagina || '').toLowerCase() === 'tutorial';
  return HtmlService.createHtmlOutputFromFile(tutorial ? 'Tutorial' : 'Index')
    .setTitle(tutorial ? 'Manual da Rota Preventiva' : 'Rota Preventiva | Estado-Maior CPE / PMRv')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * API JSON para o aplicativo instalável (Cloudflare Pages): o app no celular envia {fn, arg} por POST e recebe {ok, v} ou {ok:false, e}.
 * Só as funções que a tela usa podem ser chamadas (as mesmas do google.script.run). Os dados e as senhas continuam na planilha.
 */
function apiFns_() {   // referências diretas (não dependem do objeto global)
  return { analisarClima, calcularRotaAvancada, calcularTrajeto, calibIniciar, calibStatus, calibrarPlanoRodoviario, dadosAbas, dadosConcluir, dadosDesfazer, dadosIniciar, dadosLote, execAtivas, execAtualizar, execDetalhe, execIniciar, execListar, execResponderOrdem, gestaoAtivarPlano, gestaoBuscarEndereco, gestaoExcluirGestor, gestaoExcluirPlano, gestaoListarGestores, gestaoListarPlanos, gestaoLogin, gestaoSair, gestaoSalvarGestor, gestaoSalvarPlano, gestaoSessao, gestaoStatus, gestaoTrocarSenha, getAlertasVia, getDadosCompletosFiltros, getUrlApp, identificarRodovias, operacoesAnalise, planoDoDia, propostaDecidir, propostaVisto, propostasListar, propostasPendentes, rotasAcesso };
}
function doPost(e) {
  let out;
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fns = apiFns_(), fn = Object.prototype.hasOwnProperty.call(fns, req.fn) ? fns[req.fn] : null;
    if (!fn) throw new Error('Função não disponível: ' + String(req.fn).slice(0, 40));
    const v = fn(req.arg);
    out = { ok: true, v: v === undefined ? null : v };
  } catch (err) { out = { ok: false, e: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/** Endereço público do aplicativo (usado pelos links entre o app e o tutorial). */
function getUrlApp() {
  return ScriptApp.getService().getUrl();
}

const CFG = {
  STV_SHEETS: ['DADOS_STV', 'STV', 'Base STV', 'Dados STV'],
  PLANO_SHEETS: ['PLANO_RODOVIARIO', 'PLANO RODOVIARIO', 'Plano Rodoviário'],
  PLANO_CACHE: '_CACHE_PLANO',   // traçado calibrado de cada trecho do plano (aba oculta)
  TOL_MALHA_M: 300,              // distância máxima do acidente ao traçado para contar como "na malha"
  RAZAO_OK: [0.75, 1.35],        // comprimento do traçado ÷ extensão (Fim − Início) aceito na calibração
  ARTICULACAO_SHEETS: ['ARTICULACAO', 'ARTICULAÇÃO', 'Articulacao', 'Articulação'],
  ALERT_SHEETS: ['BLOQUEIOS', 'ALERTAS', 'INTERDICOES', 'INTERDIÇÕES'],
  IFRV_SHEETS: ['IFRV', 'FURTO_ROUBO', 'FURTOS E ROUBOS', 'Furto e Roubo de Veículos'],
  OPER_SHEETS: ['OPERACOES', 'OPERAÇÕES', 'Operacoes', 'Operações', 'ATIVIDADES'],   // RAT/POG/BOS: operações realizadas
  VOLUME_SHEETS: ['VOLUME_TRAFEGO', 'VOLUME TRAFEGO', 'Volume de tráfego', 'VMD'],
  HIST_TRANSITO: '_HIST_TRANSITO',   // amostras do índice de lentidão (Google) para formar histórico
  DICTIONARY_SHEETS: ['Mapa Frações', 'Mapa Fracoes', 'Dicionário', 'Dicionario'],
  CACHE_PREFIX: 'rota_preventiva_v10_',
  CACHE_SECONDS: 1800,
  HEADER_SCAN_ROWS: 15,
  SAMPLE_ROWS: 300,
  MAX_CELLS: 16000,       // células de ~110 m enviadas ao mapa (reagrupadas no navegador), somando os indicadores
  MAX_WAYPOINTS: 23,      // limite do Google Directions (Apps Script)
  W_RECENTE: 0.6,         // Ponderação Recente (w2026)
  W_HISTORICO: 0.4,
  UF: 'MG'
};

const TYPES = ['rpm', 'cia', 'pelotao', 'grupamento', 'cidade'];
const HIER = ['rpm', 'cia', 'pelotao', 'grupamento'];
const FRAC = ['cia', 'pelotao', 'grupamento'];
const JOIN = ' › ';

/** Sinônimos aceitos no cabeçalho (comparados sem acento, minúsculos, sem pontuação). */
const FIELD_ALIASES = {
  rpm: ['rpm', 'regiao', 'regiao policial', 'regiao da policia militar', 'regiao pm'],
  cia: ['cia', 'companhia', 'cia pmrv', 'companhia pmrv', 'cia rv', 'cias'],
  pelotao: ['pelotao', 'pel', 'pel pmrv', 'pelotao pmrv', 'pelotoes'],
  grupamento: ['grupamento', 'gp', 'gp pmrv', 'grupamento pmrv', 'destacamento', 'grupamentos'],
  cidade: ['municipio', 'cidade', 'municipio cidade', 'localidade', 'municipios', 'cidades',
           'municipio atendido', 'municipios atendidos', 'area de responsabilidade', 'mun', 'ibge'],
  sede: ['sede', 'municipio sede', 'cidade sede', 'sede da fracao'],
  fracao: ['fracao', 'fracao responsavel', 'unidade', 'unidade responsavel', 'ueop', 'subunidade',
           'lotacao', 'uop', 'fracao pmrv', 'unidade pmrv', 'hierarquia', 'responsavel', 'fracoes'],
  lat: ['latitude', 'lat', 'y', 'coord y'],
  lng: ['longitude', 'long', 'lng', 'lon', 'x', 'coord x'],
  coord: ['coordenadas', 'coordenada', 'lat long', 'latlong', 'lat lng', 'geolocalizacao'],
  data: ['data', 'data fato', 'data do fato', 'data ocorrencia', 'dt fato', 'dt', 'data hora', 'data hora fato'],
  hora: ['hora', 'horario', 'hora fato', 'hora do fato', 'hora ocorrencia', 'data hora', 'data hora fato'],
  escore: ['escore', 'score', 'escore de risco', 'risco', 'indice de risco', 'peso', 'gravidade'],
  rodovia: ['rodovia', 'br', 'via', 'rodovia km', 'trecho', 'logradouro nome', 'nome logradouro'],   // REDS: logradouro_nome = "MG 050"
  km: ['km', 'marco km', 'quilometro', 'numero endereco'],                                         // REDS: numero_endereco = km na rodovia
  ini: ['inicio', 'km inicio', 'km inicial', 'inicio km', 'km ini'],
  fim: ['fim', 'km fim', 'km final', 'fim km'],
  extensao: ['extensao', 'extensao km', 'ext'],
  descIni: ['descricao inicio'],
  descFim: ['descricao fim'],
  latIni: ['lat inicio', 'latitude inicio', 'lat ini', 'lat inicial', 'latitude inicial'],
  lngIni: ['long inicio', 'longitude inicio', 'lon inicio', 'lng inicio', 'long ini', 'longitude inicial'],
  latFim: ['lat fim', 'latitude fim', 'lat final', 'latitude final'],
  lngFim: ['long fim', 'longitude fim', 'lon fim', 'lng fim', 'longitude final'],
  situacao: ['situacao'],
  tipo: ['tipo', 'natureza', 'tipo alerta', 'categoria'],
  descricao: ['descricao', 'observacao', 'obs', 'detalhe', 'historico']
};
const CODE_WORDS = ['cod', 'codigo', 'id', 'num', 'numero', 'nr', 'n', 'ibge', 'sigla', 'reds', 'chave'];
const NAME_WORDS = ['nome', 'descricao', 'desc', 'extenso'];

/** Reconhece RPM/Cia/Pel/Gp dentro de qualquer texto ("1ª RPM", "RPM 1", "3º PEL/2ª CIA"...). */
const HIER_RX = {
  rpm: [/(\d{1,2})\s*[ªºa°]?\s*\.?\s*RPM(?![A-Z])/i, /RPM\s*[-:]?\s*(\d{1,2})(?!\d)/i,
        /(\d{1,2})\s*[ªºa°]?\s*\.?\s*REGI[AÃ]O/i],
  cia: [/(\d{1,2})\s*[ªºa°]?\s*\.?\s*(?:CIA|COMPANHIA)(?![A-Z])/i, /(?:CIA|COMPANHIA)\s*[-:]?\s*(\d{1,2})(?!\d)/i],
  pelotao: [/(\d{1,2})\s*[ºo°]?\s*\.?\s*PEL(?:OT[AÃ]O)?(?![A-Z])/i, /PEL(?:OT[AÃ]O)?\s*[-:]?\s*(\d{1,2})(?!\d)/i],
  grupamento: [/(\d{1,2})\s*[ºo°]?\s*\.?\s*(?:GP|GRUP(?:AMENTO)?)(?![A-Z])/i, /(?:GP|GRUPAMENTO)\s*[-:]?\s*(\d{1,2})(?!\d)/i]
};

/* ======================================================================= */
/*  API chamada pelo front-end                                             */
/* ======================================================================= */

/** Opções dos seletores em forma de "tuplas" [RPM, Cia, Pel, Gp, Município, Sede] para a cascata. */
function getDadosCompletosFiltros() {
  const cached = cacheGet_('options');
  if (cached) return cached;
  const ctx = loadContext_();
  const result = {
    tuplas: ctx.tuples,
    rpms: ctx.options.rpm, cias: ctx.options.cia, pelotoes: ctx.options.pelotao,
    grupamentos: ctx.options.grupamento, cidades: ctx.options.cidade,
    pesos: { recente: CFG.W_RECENTE, historico: CFG.W_HISTORICO },
    avisos: ctx.warnings,
    leitura: ctx.sheetsInfo
  };
  if (!ctx.warnings.length) cacheSet_('options', result);
  return result;
}

/**
 * Filtra a base STV e devolve células de ~110 m já agregadas. O navegador reagrupa
 * essas células conforme a régua de densidade, sem nova consulta à planilha.
 */
function calcularRotaAvancada(p) {
  p = p || {};
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ctx = cacheGet_('ctx') || loadContext_();
  const found = findStvTable_(ss, ctx.codeToFrac);
  if (!found) throw new Error('Não encontrei a base STV: nenhuma aba tem colunas de Latitude/Longitude (ou "Coordenadas").');
  const tz = ss.getSpreadsheetTimeZone();
  // Fontes: acidentes (STV) e, se existir, a aba IFRV (furtos e roubos de veículos)
  const sources = [{ table: found.table, tipo: 0 }];
  let ifrvSheet = findSheet_(ss, CFG.IFRV_SHEETS), ifrvEstrito = false;
  if (!ifrvSheet) { ifrvSheet = operSheet_(ss); ifrvEstrito = !!ifrvSheet; }   // sem aba IFRV: furtos/roubos (C01155/C01157) da aba de operações
  const ifrvInfo = { aba: !!ifrvSheet, fonte: ifrvSheet ? ifrvSheet.getName() : '', linhas: 0, usados: 0, semLocal: 0, recuperacao: 0, semNatureza: 0, porKm: 0 };
  if (ifrvSheet && (!found.sheet || ifrvSheet.getSheetId() !== found.sheet.getSheetId())) {
    const tb = readTable_(ifrvSheet, { fracCodes: ctx.codeToFrac });
    ifrvInfo.linhas = tb.rows.length;
    ifrvInfo.colunas = Object.keys(tb.columns).filter(k => tb.columns[k] >= 0).map(k => k + '=' + (tb.headers[tb.columns[k]] || ''));
    if (tb.rows.length) sources.push({ table: tb, tipo: 'ifrv' });
  }
  const lin = linearRef_(ss, ctx);
  const cont = [0, 0, 0, 0];   // acidentes, furtos, roubos, furto/roubo sem natureza

  const sel = {
    rpm: selectedKey_(p.rpm), cia: selectedKey_(p.cia), pelotao: selectedKey_(p.pelotao),
    grupamento: selectedKey_(p.grupamento), cidade: selectedKey_(p.cidade)
  };
  const fracFilter = !!(sel.cia || sel.pelotao || sel.grupamento);
  const sedeLevel = sel.grupamento ? 'grupamento' : sel.pelotao ? 'pelotao' : 'cia';
  const from = finite_(p.horaInicio), to = finite_(p.horaFim), useHours = from !== null && to !== null;

  // Data de referência da ponderação recente: hoje; se a base for mais antiga, o registro mais recente.
  let maxDate = 0;
  sources.forEach(src => { const cl = src.table.columns; if (cl.data >= 0) src.table.rows.forEach(r => { const d = parseDate_(r[cl.data]); if (d && d > maxDate && d <= Date.now() + 864e5) maxDate = d; }); });
  const today = Date.now();
  let ref = today, refAjustada = false;
  if (maxDate && maxDate < today - 90 * 864e5) { ref = maxDate; refAjustada = true; }

  const cells = Object.create(null), sedes = Object.create(null);
  const box = { s: 90, n: -90, w: 180, e: -180 };
  let total = 0, minDate = 0;
  // Eventos individuais (célula, dia, hora) para o treino dos modelos no navegador.
  const tzOff = new Date(ref).getTimezoneOffset() * 60000;
  const dayOf = ms => Math.floor((ms - tzOff) / 864e5);
  const evKey = [], evDay = [], evHour = [];

  sources.forEach(src => { const table = src.table, col = table.columns, natCols = src.tipo === 'ifrv' ? naturezaCols_(table) : null;
  const kmPorEndereco = col.km >= 0 && /endereco/.test(key_(table.headers[col.km]));
  table.rows.forEach(r => {
    let tipo = src.tipo;
    if (tipo === 'ifrv') {
      tipo = naturezaIfrv_(r, natCols);
      if (ifrvEstrito && (tipo === 3 || tipo === -2)) return;   // aba de operações: só o que é furto ou roubo
      if (tipo === -2) tipo = 3;
      if (tipo < 0) { ifrvInfo.recuperacao++; return; }   // recuperação/localização de veículo não é furto nem roubo
      if (tipo === 3) ifrvInfo.semNatureza++;
    }
    let lat = null, lng = null;
    if (col.lat >= 0 && col.lng >= 0) { lat = coord_(r[col.lat], 90); lng = coord_(r[col.lng], 180); }
    else if (col.coord >= 0) { const c = splitCoord_(r[col.coord]); lat = c[0]; lng = c[1]; }
    if ((lat === null || lng === null || (lat === 0 && lng === 0)) && col.rodovia >= 0 && col.km >= 0 && (!kmPorEndereco || rodoviaOk_(r[col.rodovia]))) {
      const pt = lin.pointAt(r[col.rodovia], number_(r[col.km]));   // sem coordenada: rodovia + km pela malha calibrada
      if (pt) { lat = pt[0]; lng = pt[1]; if (src.tipo === 'ifrv') ifrvInfo.porKm++; }
    }
    if (lat === null || lng === null || (lat === 0 && lng === 0)) { if (src.tipo === 'ifrv') ifrvInfo.semLocal++; return; }

    const v = rowOwn_(r, table, ctx);
    const city = v.cidade ? ctx.cities[key_(v.cidade)] : null;
    const rpm = v.rpm || (city ? city.rpm || city.rpmFrac : '') || '';
    if (sel.rpm && key_(rpm) !== sel.rpm) return;
    if (sel.cidade && key_(v.cidade) !== sel.cidade) return;
    const cands = candidates_(v, city);
    let frac = null;
    if (fracFilter) { frac = cands.find(f => matchFrac_(f, sel)); if (!frac) return; }
    else frac = cands[0] || null;

    let hour = null;
    if (col.hora >= 0) hour = getHour_(r[col.hora], tz);
    if (useHours && hour !== null && !inWindow_(hour, from, to)) return;

    total++; cont[tipo]++; if (src.tipo === 'ifrv') ifrvInfo.usados++;
    box.s = Math.min(box.s, lat); box.n = Math.max(box.n, lat);
    box.w = Math.min(box.w, lng); box.e = Math.max(box.e, lng);

    const k = lat.toFixed(3) + ',' + lng.toFixed(3) + '|' + tipo;   // uma célula por indicador
    let c = cells[k];
    if (!c) c = cells[k] = { key: k, t: tipo, la: 0, lo: 0, n: 0, s: 0, sn: 0, r: [0, 0, 0, 0, 0], h: null, w: null, rd: '', ci: '', fr: '', sd: '', km: null, ul: 0 };
    c.la += lat; c.lo += lng; c.n++;
    const sev = col.escore >= 0 ? number_(r[col.escore]) : null;
    if (sev !== null) { c.s += sev; c.sn++; }
    if (hour !== null) { if (!c.h) c.h = new Array(24).fill(0); c.h[hour]++; }
    const d = col.data >= 0 ? parseDate_(r[col.data]) : null;
    if (d) { evKey.push(k); evDay.push(dayOf(d)); evHour.push(hour === null ? -1 : hour); }
    if (d) {
      const age = (ref - d) / 864e5;
      if (age <= 30) c.r[0]++;
      if (age <= 60) c.r[1]++;
      if (age <= 90) c.r[2]++;
      if (age > 90 && age <= 180) c.r[3]++;   // trimestre anterior (tendência)
      if (age <= 365) c.r[4]++;
      if (!c.w) c.w = [0, 0, 0, 0, 0, 0, 0];
      c.w[new Date(d).getDay()]++;
      if (d > c.ul) c.ul = d;
      if (!minDate || d < minDate) minDate = d;
    }
    const rv = col.rodovia >= 0 ? String(r[col.rodovia] || '').trim() : '';
    if (rv && (!c.rd || (!rodoviaOk_(c.rd) && rodoviaOk_(rv)))) { c.rd = rv; c.km = null; }   // prefere o nome da rodovia ao da rua
    if (!c.ci) c.ci = v.cidade || '';
    if (!c.fr && frac) { c.fr = fracLabel_(frac); c.sd = frac.sede || ''; }
    if (col.km >= 0 && (!kmPorEndereco || (rodoviaOk_(rv) && rodKey_(rv) === rodKey_(c.rd)))) {   // nº do endereço só é km quando o logradouro é rodovia
      const km = number_(r[col.km]);
      if (km !== null && (!kmPorEndereco || (km > 0 && km < 1200))) (c._k = c._k || []).push(km);
    }
    const sd = frac ? (frac.sedes && frac.sedes[sedeLevel]) || frac.sede : '';
    if (sd) sedes[sd] = (sedes[sd] || 0) + 1;
  });
  });

  const out = Object.keys(cells).map(k => {
    const c = cells[k];
    c.la = round_(c.la / c.n, 6); c.lo = round_(c.lo / c.n, 6);
    if (c._k) {   // km do trecho: faixa central dos valores (descarta km digitado errado)
      const v = c._k.sort((a, b) => a - b), q = f => v[Math.min(v.length - 1, Math.floor(f * v.length))], med = q(0.5);
      c.km = Math.abs(q(0.9) - q(0.1)) <= 5 ? [q(0.1), q(0.9)] : [med, med];
      delete c._k;
    }
    c.ul = c.ul ? Utilities.formatDate(new Date(c.ul), tz, 'dd/MM/yyyy') : '';
    if (lin.segs.length) {
      // Km do acidente: projeção da coordenada sobre o traçado calibrado do plano rodoviário.
      const m = lin.match(c.la, c.lo);
      if (m) { c.rd = m.rod; c.km = [m.km, m.km]; c.mr = 1; c.sf = m.fr; c.dm = m.dist; }
      else c.mr = 0;
    }
    return c;
  }).sort((a, b) => b.n - a.n).slice(0, CFG.MAX_CELLS);
  const vol = volumeTrafego_(ss);
  if (vol.n) out.forEach(c => { const v = vol.at(c.rd, c.km); if (v) c.vm = v; });
  const idx = {};
  out.forEach((c, i) => { idx[c.key] = i; delete c.key; });
  const ev = [];   // [índice da célula, dia (dias desde 1970, horário local), hora ou -1] em sequência
  for (let i = 0; i < evKey.length; i++) { const ci = idx[evKey[i]]; if (ci !== undefined) ev.push(ci, evDay[i], evHour[i]); }

  // Origem sugerida: sede da fração filtrada (ou o município escolhido).
  let sedeNome = '';
  if (fracFilter) sedeNome = Object.keys(sedes).sort((a, b) => sedes[b] - sedes[a])[0] || '';
  if (!sedeNome && sel.cidade) sedeNome = String(p.cidade || '');
  const origemSede = sedeNome ? geocode_(sedeNome) : null;
  const malha = planoSegments_(ss, ctx, sel, fracFilter);

  return {
    cells: out,
    bounds: total ? [[box.s, box.w], [box.n, box.e]] : null,
    totalRegistros: total,
    referencia: Utilities.formatDate(new Date(ref), tz, 'dd/MM/yyyy'),
    referenciaAjustada: refAjustada,
    diasBase: minDate ? Math.max(1, Math.round((ref - minDate) / 864e5)) : null,
    ev: ev,
    diaRef: dayOf(ref),
    temHora: sources.some(s => s.table.columns.hora >= 0), temData: sources.some(s => s.table.columns.data >= 0), temEscore: found.table.columns.escore >= 0,
    origemSede: origemSede,
    malha: malha,
    calibracao: lin.info,
    malhaGeo: malhaGeo_(lin, total ? box : null),
    planoGestor: planoGestorSeguro_(p),
    volume: Object.assign({ celulas: out.filter(c => c.vm).length }, vol.info),
    indicadores: { acidentes: cont[0], furtos: cont[1], roubos: cont[2], semNatureza: cont[3], ifrv: ifrvInfo },
    pesos: { recente: CFG.W_RECENTE, historico: CFG.W_HISTORICO }
  };
}

/** Rota do gestor vigente hoje para a seleção (falha na leitura não impede a análise). */
function planoGestorSeguro_(p) {
  try { return planoDoDia({ cia: p.cia, pelotao: p.pelotao, grupamento: p.grupamento, cidade: p.cidade }); }
  catch (e) { return null; }
}

/* ======================================================================= */
/*  Clima (Open-Meteo: gratuito, sem cadastro, uso não comercial)           */
/* ======================================================================= */

/**
 * Chuva horária histórica e previsão dos próximos 7 dias para até 6 pontos da área.
 * req = { pontos: [{lat,lng}], inicio: 'aaaa-mm-dd', fim: 'aaaa-mm-dd' }
 * Retorno por ponto: horas com chuva (índice da hora desde o início, mm×10) e previsão horária.
 */
function analisarClima(req) {
  req = req || {};
  const pts = (req.pontos || []).slice(0, 6);
  if (!pts.length || !req.inicio || !req.fim) return { ok: false, motivo: 'Parâmetros ausentes' };
  const cacheKey = 'clima_' + digest_(JSON.stringify(req));
  const hit = cacheGet_(cacheKey);
  if (hit) return hit;
  const tz = encodeURIComponent('America/Sao_Paulo');
  const reqs = [];
  pts.forEach(p => {
    const ll = 'latitude=' + Number(p.lat).toFixed(3) + '&longitude=' + Number(p.lng).toFixed(3);
    reqs.push({ url: 'https://archive-api.open-meteo.com/v1/archive?' + ll + '&start_date=' + req.inicio + '&end_date=' + req.fim + '&hourly=precipitation&timezone=' + tz, muteHttpExceptions: true });
    reqs.push({ url: 'https://api.open-meteo.com/v1/forecast?' + ll + '&hourly=precipitation,precipitation_probability&forecast_days=7&timezone=' + tz, muteHttpExceptions: true });
  });
  let res;
  try { res = UrlFetchApp.fetchAll(reqs); }
  catch (e) { return { ok: false, motivo: 'Open-Meteo indisponível: ' + (e.message || e) }; }
  const out = { ok: true, inicio: req.inicio, fim: req.fim, pontos: [] };
  for (let i = 0; i < pts.length; i++) {
    const hist = safeJson_(res[2 * i]), prev = safeJson_(res[2 * i + 1]);
    const item = { lat: pts[i].lat, lng: pts[i].lng, chuva: [], horas: 0, previsao: null };
    if (hist && hist.hourly && hist.hourly.precipitation) {
      const pr = hist.hourly.precipitation;
      item.horas = pr.length;
      for (let h = 0; h < pr.length; h++) if (pr[h] >= 0.1) item.chuva.push(h, Math.round(pr[h] * 10));
      item.inicioHist = hist.hourly.time && hist.hourly.time[0];
    } else item.erro = (hist && hist.reason) || 'sem histórico';
    if (prev && prev.hourly) item.previsao = { inicio: prev.hourly.time && prev.hourly.time[0], mm: prev.hourly.precipitation || [], prob: prev.hourly.precipitation_probability || [] };
    out.pontos.push(item);
  }
  if (!out.pontos.some(p => p.horas)) return { ok: false, motivo: out.pontos.map(p => p.erro).filter(Boolean)[0] || 'sem dados' };
  cacheSet_(cacheKey, out, 21600);
  return out;
}
function safeJson_(resp) {
  try { return resp.getResponseCode() === 200 ? JSON.parse(resp.getContentText()) : JSON.parse(resp.getContentText() || 'null'); }
  catch (e) { return null; }
}

/**
 * Identifica a rodovia de cada ponto (geocodificação reversa do Google), já que a base
 * STV não traz rodovia. Resultado guardado na aba oculta _CACHE_RODOVIAS para poupar cota.
 * pts = [{id, lat, lng}] → { id: {rodovia, local} }
 */
function identificarRodovias(pts) {
  pts = (pts || []).slice(0, 60);
  const store = geoStore_(), out = {}, novos = [];
  pts.forEach(p => {
    const k = Number(p.lat).toFixed(3) + ',' + Number(p.lng).toFixed(3);
    let v = store.map[k];
    if (!v) {
      try { v = parseRoad_(Maps.newGeocoder().setLanguage('pt-BR').setRegion('br').reverseGeocode(p.lat, p.lng)); }
      catch (e) { v = null; }
      if (v) { store.map[k] = v; novos.push([k, v.rodovia, v.local]); }
    }
    if (v) out[p.id] = v;
  });
  if (novos.length && store.sheet) {
    try { store.sheet.getRange(store.sheet.getLastRow() + 1, 1, novos.length, 3).setValues(novos); } catch (e) { /* sem permissão de escrita */ }
  }
  return out;
}
function geoStore_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName('_CACHE_RODOVIAS');
  try {
    if (!sh) { sh = ss.insertSheet('_CACHE_RODOVIAS'); sh.getRange(1, 1, 1, 3).setValues([['chave', 'via', 'local']]); sh.hideSheet(); }
  } catch (e) { sh = null; }
  const map = {};
  if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().forEach(r => { map[r[0]] = { rodovia: String(r[1] || ''), local: String(r[2] || '') }; });
  return { sheet: sh, map: map };
}
function parseRoad_(res) {
  if (!res || res.status !== 'OK' || !res.results) return null;
  let road = '', local = '';
  res.results.forEach(r => (r.address_components || []).forEach(c => {
    const txt = (c.short_name || '') + ' ' + (c.long_name || '');
    if (c.types.indexOf('route') >= 0) {
      const m = txt.match(/\b(BR|MG|LMG|AMG|MGC)[- ]?(\d{2,3})\b/i);
      if (m && !/^(BR|MG|LMG|AMG|MGC)-/.test(road)) road = m[1].toUpperCase() + '-' + m[2];
      else if (!road) road = c.short_name || c.long_name;
    }
    if (!local && c.types.indexOf('administrative_area_level_2') >= 0) local = c.long_name;
  }));
  return { rodovia: road, local: local };
}

/* ======================================================================= */
/*  Referência linear: km de cada acidente a partir do PLANO_RODOVIARIO     */
/* ======================================================================= */

/** Todos os trechos do plano (sem filtro), com a fração responsável e a chave de calibração. */
function planoRows_(ss, ctx) {
  const sh = findSheet_(ss, CFG.PLANO_SHEETS);
  if (!sh) return [];
  const t = readTable_(sh), c = t.columns;
  if (c.rodovia < 0 || c.ini < 0 || c.fim < 0) return [];
  const out = [];
  t.rows.forEach(r => {
    const rod = String(r[c.rodovia] || '').trim();
    const ini = number_(r[c.ini]), fim = number_(r[c.fim]);
    if (!rod || isJunk_(rod) || ini === null || fim === null || ini === fim) return;
    const v = rowOwn_(r, t, ctx);
    const city = v.cidade ? ctx.cities[key_(v.cidade)] : null;
    const frac = candidates_(v, city)[0] || null;
    const pt = (a, b) => { const la = a >= 0 ? coord_(r[a], 90) : null, lo = b >= 0 ? coord_(r[b], 180) : null; return la !== null && lo !== null ? [la, lo] : null; };
    out.push({
      key: [key_(rod).replace(/[^a-z0-9]/g, ''), ini, fim, key_(v.cidade)].join('|'),
      rod: rod, ini: ini, fim: fim, mun: v.cidade || '', fr: frac ? fracLabel_(frac) : '',
      di: c.descIni >= 0 ? String(r[c.descIni] || '').trim() : '',
      df: c.descFim >= 0 ? String(r[c.descFim] || '').trim() : '',
      a: pt(c.latIni, c.lngIni), b: pt(c.latFim, c.lngFim)
    });
  });
  return out;
}

function planoCache_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CFG.PLANO_CACHE);
  if (!sh) {
    try {
      sh = ss.insertSheet(CFG.PLANO_CACHE);
      sh.getRange(1, 1, 1, 7).setValues([['chave', 'via', 'origem', 'status', 'razao', 'comprimento_m', 'polyline']]);
      sh.hideSheet();
    } catch (e) { return { sheet: null, map: {}, rowOf: {} }; }
  }
  const map = {}, rowOf = {};
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().forEach((r, i) => {
    map[r[0]] = { status: String(r[3]), razao: Number(r[4]), len: Number(r[5]), poly: String(r[6] || ''), origem: String(r[2]) };
    rowOf[r[0]] = i + 2;
  });
  return { sheet: sh, map: map, rowOf: rowOf };
}

/**
 * Calibra o PLANO_RODOVIARIO: para cada trecho, localiza início e fim (coordenadas das
 * colunas Lat/Long Início/Fim, se existirem; senão, pela Descrição Início/Fim + município),
 * pede ao Google o traçado viário entre eles e confere o comprimento com Fim − Início.
 * Roda por até ~4,5 min e agenda a continuação sozinha. Execute pelo editor (ou pelo botão no app).
 */
/** Erro de cota diária do Google (o trecho não falhou de verdade: tenta de novo mais tarde). */
function isQuota_(msg) { return /too many times|quota|OVER_QUERY_LIMIT|limit exceeded|excedid|cota/i.test(String(msg || '')); }
function calibEstado_(o) {
  const p = PropertiesService.getScriptProperties();
  if (o) p.setProperty('CALIB_ESTADO', JSON.stringify(Object.assign({}, calibEstado_(), o)));
  try { return JSON.parse(p.getProperty('CALIB_ESTADO') || '{}'); } catch (e) { return {}; }
}
function agendarCalib_(ms) {
  try {
    ScriptApp.getProjectTriggers().filter(tr => tr.getHandlerFunction() === 'calibrarPlanoRodoviario').forEach(tr => ScriptApp.deleteTrigger(tr));
    if (ms) ScriptApp.newTrigger('calibrarPlanoRodoviario').timeBased().after(ms).create();
    return true;
  } catch (e) { return false; }   // sem permissão de gatilho: basta executar de novo
}
function calibrarPlanoRodoviario(refazer) {
  const t0 = Date.now(), ss = SpreadsheetApp.getActiveSpreadsheet();
  const est0 = calibEstado_();
  if (est0.estado === 'rodando' && t0 - (est0.desdeMs || 0) < 330000) return Object.assign({ ok: false, motivo: 'A calibração já está em andamento.' }, est0);
  calibEstado_({ estado: 'rodando', desde: agora_(), desdeMs: t0, msg: '' });
  const ctx = cacheGet_('ctx') || loadContext_();
  const rows = planoRows_(ss, ctx);
  if (!rows.length) return { ok: false, motivo: 'PLANO_RODOVIARIO sem colunas Rodovia, Início e Fim.' };
  const cache = planoCache_();
  if (!cache.sheet) return { ok: false, motivo: 'Sem permissão para criar a aba ' + CFG.PLANO_CACHE + '.' };
  let feitos = 0, pendentes = 0, cota = false;
  const seen = {};
  for (let i = 0; i < rows.length; i++) {
    const s = rows[i];
    if (seen[s.key]) continue; seen[s.key] = 1;
    const prev = cache.map[s.key];
    if (prev && !isQuota_(prev.status) && (prev.status === 'ok' || (refazer !== true && prev.status))) continue;
    if (cota || Date.now() - t0 > 270000) { pendentes++; continue; }
    const res = calibrarTrecho_(s);
    if (res.quota) { cota = true; pendentes++; continue; }   // cota do dia esgotada: não grava como falha
    const line = [s.key, s.rod, res.origem, res.status, res.razao, res.len, res.poly];
    if (cache.rowOf[s.key]) cache.sheet.getRange(cache.rowOf[s.key], 1, 1, 7).setValues([line]);
    else { cache.sheet.appendRow(line); cache.rowOf[s.key] = cache.sheet.getLastRow(); }
    feitos++;
  }
  // Continua sozinho: em 1 minuto se faltou tempo; em 6 horas se a cota diária do Google acabou.
  const espera = !pendentes ? 0 : cota ? 6 * 3600e3 : 60000;
  const agendou = agendarCalib_(espera);
  const resumo = resumoCalibracao_(rows, planoCache_().map);
  resumo.feitosAgora = feitos; resumo.pendentes = pendentes;
  const est = calibEstado_({ estado: !pendentes ? 'concluida' : !agendou ? 'parada' : cota ? 'aguardando cota' : 'agendada',
    fim: agora_(), proxima: espera && agendou ? Utilities.formatDate(new Date(Date.now() + espera), ss.getSpreadsheetTimeZone(), 'dd/MM HH:mm') : '',
    feitosUltima: feitos, msg: !agendou && pendentes ? 'Sem permissão para agendar a continuação: execute de novo.' : cota ? 'Cota diária de consultas do Google esgotada; retoma sozinho.' : '' });
  resumo.estado = est.estado;
  Logger.log(JSON.stringify(resumo));
  return resumo;
}

function calibrarTrecho_(s) {
  const out = { origem: '', status: '', razao: '', len: '', poly: '' };
  try {
    let a = s.a, b = s.b;
    out.origem = a && b ? 'coordenadas' : 'descrição';
    const geo = txt => {
      if (!txt) return null;
      const q = [s.rod + ' ' + txt, txt].map(x => x + (s.mun ? ', ' + s.mun : '') + ', ' + CFG.UF + ', Brasil');
      for (let i = 0; i < q.length; i++) {
        const r = Maps.newGeocoder().setRegion('br').setLanguage('pt-BR').geocode(q[i]);
        if (r.status === 'OVER_QUERY_LIMIT') throw new Error('OVER_QUERY_LIMIT');
        if (r.status === 'OK' && r.results.length) { const l = r.results[0].geometry.location; return [l.lat, l.lng]; }
      }
      return null;
    };
    if (!a) a = geo(s.di);
    if (!b) b = geo(s.df);
    if (!a || !b) { out.status = 'falha: início/fim não localizados'; return out; }
    const res = Maps.newDirectionFinder().setRegion('br').setMode(Maps.DirectionFinder.Mode.DRIVING)
      .setOrigin(a[0], a[1]).setDestination(b[0], b[1]).getDirections();
    if (res && res.status === 'OVER_QUERY_LIMIT') throw new Error('OVER_QUERY_LIMIT');
    if (!res || res.status !== 'OK' || !res.routes.length) { out.status = 'falha: sem traçado (' + (res && res.status) + ')'; return out; }
    const rt = res.routes[0];
    const len = rt.legs.reduce((x, l) => x + l.distance.value, 0);
    const razao = len / (Math.abs(s.fim - s.ini) * 1000);
    out.len = len; out.razao = round_(razao, 2); out.poly = rt.overview_polyline.points;
    out.status = razao >= CFG.RAZAO_OK[0] && razao <= CFG.RAZAO_OK[1] ? 'ok' : 'revisar';
  } catch (e) { out.status = 'falha: ' + (e.message || e); if (isQuota_(e.message || e)) out.quota = true; }
  return out;
}

function resumoCalibracao_(rows, map) {
  const r = { trechos: 0, ok: 0, revisar: 0, falha: 0, semCalibrar: 0 };
  const seen = {};
  rows.forEach(s => {
    if (seen[s.key]) return; seen[s.key] = 1; r.trechos++;
    const m = map[s.key];
    if (!m || !m.status || isQuota_(m.status)) r.semCalibrar++;
    else if (m.status === 'ok') r.ok++;
    else if (m.status === 'revisar') r.revisar++;
    else r.falha++;
  });
  return r;
}

/** Monta o índice espacial dos trechos calibrados ("ok") e a função de projeção ponto → km. */
function linearRef_(ss, ctx) {
  const rows = planoRows_(ss, ctx);
  const empty = { segs: [], match: () => null, pointAt: () => null, info: null };
  if (!rows.length) return empty;
  const cache = planoCache_();
  const info = resumoCalibracao_(rows, cache.map);
  const segs = [], grid = {}, G = 0.01, pad = CFG.TOL_MALHA_M / 111320;
  const seen = {};
  rows.forEach(s => {
    const m = cache.map[s.key];
    if (seen[s.key] || !m || m.status !== 'ok' || !m.poly) return;
    seen[s.key] = 1;
    const pts = pairs_(Maps.decodePolyline(m.poly));
    if (pts.length < 2) return;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distM_(pts[i - 1], pts[i]));
    const seg = { rod: s.rod, ini: s.ini, fim: s.fim, fr: s.fr, pts: pts, cum: cum, len: cum[cum.length - 1] };
    const si = segs.push(seg) - 1;
    for (let i = 0; i + 1 < pts.length; i++) {
      const la0 = Math.min(pts[i][0], pts[i + 1][0]) - pad, la1 = Math.max(pts[i][0], pts[i + 1][0]) + pad;
      const lo0 = Math.min(pts[i][1], pts[i + 1][1]) - pad, lo1 = Math.max(pts[i][1], pts[i + 1][1]) + pad;
      for (let y = Math.floor(la0 / G); y <= Math.floor(la1 / G); y++)
        for (let x = Math.floor(lo0 / G); x <= Math.floor(lo1 / G); x++) (grid[y + ':' + x] = grid[y + ':' + x] || []).push([si, i]);
    }
  });
  info.malhaKm = round_(segs.reduce((a, s) => a + Math.abs(s.fim - s.ini), 0), 1);
  const match = (lat, lng) => {
    const cand = grid[Math.floor(lat / G) + ':' + Math.floor(lng / G)];
    if (!cand) return null;
    let best = null;
    cand.forEach(([si, i]) => {
      const s = segs[si], p = projM_([lat, lng], s.pts[i], s.pts[i + 1]);
      if (p.d <= CFG.TOL_MALHA_M && (!best || p.d < best.d)) best = { s: s, i: i, t: p.t, d: p.d };
    });
    if (!best) return null;
    const s = best.s, along = s.cum[best.i] + best.t * (s.cum[best.i + 1] - s.cum[best.i]);
    const km = s.ini + (s.fim - s.ini) * (s.len ? along / s.len : 0);  // escala para a extensão oficial do plano
    return { rod: s.rod, km: round_(km, 1), fr: s.fr, dist: Math.round(best.d) };
  };
  /** Rodovia + km → coordenada sobre o traçado calibrado (para registros sem latitude/longitude). */
  const pointAt = (rod, km) => {
    const k = rodKey_(rod);
    if (!k || km === null) return null;
    for (const s of segs) {
      if (rodKey_(s.rod) !== k || km < Math.min(s.ini, s.fim) - 0.05 || km > Math.max(s.ini, s.fim) + 0.05 || s.fim === s.ini) continue;
      const along = Math.max(0, Math.min(s.len, (km - s.ini) / (s.fim - s.ini) * s.len));
      let i = 1; while (i < s.cum.length - 1 && s.cum[i] < along) i++;
      const f = (along - s.cum[i - 1]) / Math.max(1e-9, s.cum[i] - s.cum[i - 1]);
      return [s.pts[i - 1][0] + f * (s.pts[i][0] - s.pts[i - 1][0]), s.pts[i - 1][1] + f * (s.pts[i][1] - s.pts[i - 1][1])];
    }
    return null;
  };
  return { segs: segs, match: match, pointAt: pointAt, info: info };
}
/** Traçados calibrados da malha perto da área (para a rede viária dos postos de operação). */
function malhaGeo_(lin, box) {
  if (!lin || !lin.segs || !lin.segs.length || !box) return [];
  const pad = 0.2, out = [];
  lin.segs.forEach(s => {
    const inside = s.pts.some(p => p[0] >= box.s - pad && p[0] <= box.n + pad && p[1] >= box.w - pad && p[1] <= box.e + pad);
    if (!inside) return;
    const step = Math.max(1, Math.ceil(s.pts.length / 300));
    const pts = s.pts.filter((_, i) => i % step === 0 || i === s.pts.length - 1).map(p => [round_(p[0], 5), round_(p[1], 5)]);
    out.push({ rod: s.rod, ini: s.ini, fim: s.fim, fr: s.fr, pts: pts });
  });
  return out.slice(0, 400);
}
function distM_(a, b) {
  const cos = Math.cos(a[0] * Math.PI / 180), dy = (b[0] - a[0]) * 111320, dx = (b[1] - a[1]) * 111320 * cos;
  return Math.sqrt(dx * dx + dy * dy);
}
/** Projeção de p no segmento a→b (metros): distância e fração t do segmento. */
function projM_(p, a, b) {
  const cos = Math.cos(a[0] * Math.PI / 180);
  const bx = (b[1] - a[1]) * 111320 * cos, by = (b[0] - a[0]) * 111320;
  const px = (p[1] - a[1]) * 111320 * cos, py = (p[0] - a[0]) * 111320;
  const L2 = bx * bx + by * by;
  const t = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0;
  const dx = px - t * bx, dy = py - t * by;
  return { t: t, d: Math.sqrt(dx * dx + dy * dy) };
}

/** Trechos do PLANO_RODOVIARIO sob responsabilidade da área filtrada. */
function planoSegments_(ss, ctx, sel, fracFilter) {
  const sh = findSheet_(ss, CFG.PLANO_SHEETS);
  if (!sh) return [];
  const t = readTable_(sh), c = t.columns;
  if (c.rodovia < 0) return [];
  const out = [];
  t.rows.forEach(r => {
    const v = rowOwn_(r, t, ctx);
    const city = v.cidade ? ctx.cities[key_(v.cidade)] : null;
    const rpm = v.rpm || (city ? city.rpm || city.rpmFrac : '') || '';
    if (sel.rpm && key_(rpm) !== sel.rpm) return;
    if (sel.cidade && key_(v.cidade) !== sel.cidade) return;
    const cands = candidates_(v, city);
    let frac = cands[0] || null;
    if (fracFilter) { frac = cands.find(f => matchFrac_(f, sel)); if (!frac) return; }
    const rod = String(r[c.rodovia] || '').trim();
    if (!rod || isJunk_(rod)) return;
    const ini = c.ini >= 0 ? number_(r[c.ini]) : null, fim = c.fim >= 0 ? number_(r[c.fim]) : null;
    let ext = c.extensao >= 0 ? number_(r[c.extensao]) : null;
    if (ext === null && ini !== null && fim !== null) ext = Math.abs(fim - ini);
    out.push({
      rod: rod, ini: ini, fim: fim, ext: ext !== null ? round_(ext, 1) : null,
      di: c.descIni >= 0 ? String(r[c.descIni] || '').trim() : '',
      df: c.descFim >= 0 ? String(r[c.descFim] || '').trim() : '',
      mun: v.cidade || '', fr: frac ? fracLabel_(frac) : '',
      sit: c.situacao >= 0 ? String(r[c.situacao] || '').trim() : ''
    });
  });
  return out.slice(0, 800);
}

/**
 * Traçado viário da rota preventiva (Google Directions, dentro do app).
 * req = { origem: {lat,lng,nome}|null, pontos: [{id,lat,lng}], retornar: bool }
 */
function calcularTrajeto(req) {
  req = req || {};
  const pts = (req.pontos || []).slice(0, CFG.MAX_WAYPOINTS + 1);
  if (!pts.length) return { ok: false, motivo: 'Sem pontos' };
  const cacheKey = 'dir_' + digest_(JSON.stringify(req));
  const hit = cacheGet_(cacheKey);
  if (hit) return hit;
  try {
    const df = Maps.newDirectionFinder().setLanguage('pt-BR').setRegion('br')
      .setMode(Maps.DirectionFinder.Mode.DRIVING);
    const rest = pts.slice();
    const origin = req.origem && isFinite(req.origem.lat) ? req.origem : null;
    const first = origin ? null : rest.shift();
    const o = origin || first;
    df.setOrigin(o.lat, o.lng);
    let last = null;
    if (origin && req.retornar) df.setDestination(origin.lat, origin.lng);
    else if (rest.length) { last = rest.pop(); df.setDestination(last.lat, last.lng); }
    else df.setDestination(o.lat, o.lng);
    rest.slice(0, CFG.MAX_WAYPOINTS).forEach(p => df.addWaypoint(p.lat, p.lng));
    if (rest.length > 1 && !req.manterOrdem) df.setOptimizeWaypoints(true);   // rota do gestor: ordem definida por ele
    if (req.transito) df.setDepart(new Date());   // pede o tempo com o trânsito do momento (duration_in_traffic)
    const res = df.getDirections();
    if (!res || res.status !== 'OK' || !res.routes || !res.routes.length) return { ok: false, motivo: res && res.status };
    const route = res.routes[0];
    const order = route.waypoint_order || rest.map((_, i) => i);
    const seq = [];
    if (first) seq.push(first.id);
    order.forEach(i => seq.push(rest[i].id));
    if (last) seq.push(last.id);
    const out = {
      ok: true,
      sequencia: seq,
      path: pairs_(Maps.decodePolyline(route.overview_polyline.points)),
      legs: route.legs.map(l => ({
        km: round_(l.distance.value / 1000, 1), min: Math.round(l.duration.value / 60),
        minTransito: l.duration_in_traffic ? Math.round(l.duration_in_traffic.value / 60) : null,
        passos: (l.steps || []).slice(0, 40).map(s => ({ txt: stripHtml_(s.html_instructions), km: round_(s.distance.value / 1000, 1) }))
      })),
      resumo: route.summary || '',
      avisos: route.warnings || []
    };
    out.km = round_(out.legs.reduce((a, l) => a + l.km, 0), 1);
    out.min = out.legs.reduce((a, l) => a + l.min, 0);
    if (req.transito) {
      const comT = out.legs.filter(l => l.minTransito != null);
      out.transito = comT.length ? { ok: true, hora: agora_(), min: comT.reduce((a, l) => a + l.minTransito, 0), minLivre: comT.reduce((a, l) => a + l.min, 0) }
        : { ok: false, motivo: 'O Google não informou o tempo com trânsito para esta rota.' };
      if (comT.length) gravarTransito_(route.legs, out.legs);
    }
    cacheSet_(cacheKey, out, req.transito ? 600 : 21600);   // com trânsito, o resultado vale só 10 minutos
    return out;
  } catch (e) {
    return { ok: false, motivo: String(e && e.message || e) };
  }
}

/** Guarda cada trecho medido (hora, dia, índice de lentidão) para formar o histórico de trânsito. */
function gravarTransito_(gLegs, legs) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone(), now = new Date();
    let sh = ss.getSheetByName(CFG.HIST_TRANSITO);
    if (!sh) { sh = ss.insertSheet(CFG.HIST_TRANSITO); sh.appendRow(['data_hora', 'dia_semana', 'hora', 'lat_ini', 'lng_ini', 'lat_fim', 'lng_fim', 'km', 'min_livre', 'min_transito', 'indice']); sh.hideSheet(); }
    const rows = [];
    gLegs.forEach((g, i) => { const l = legs[i]; if (!l || l.minTransito == null || !l.min) return;
      rows.push([Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm'), Number(Utilities.formatDate(now, tz, 'u')) % 7, Number(Utilities.formatDate(now, tz, 'H')),
        round_(g.start_location.lat, 5), round_(g.start_location.lng, 5), round_(g.end_location.lat, 5), round_(g.end_location.lng, 5), l.km, l.min, l.minTransito, round_(l.minTransito / l.min, 2)]); });
    if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
  } catch (e) { /* o histórico é complementar: falha aqui não impede a rota */ }
}

/* ---------- furtos e roubos de veículos (aba IFRV) ---------- */
/** Colunas que descrevem a natureza do fato (pelo nome do cabeçalho). */
function naturezaCols_(table) {
  const nat = [], out = [];
  (table.headers || []).forEach((h, i) => {
    const k = key_(h);
    if (/natureza/.test(k) && !/secundari|complement|adicional/.test(k)) nat.push(i);   // só a natureza principal (a secundária pode ser "veículo recuperado")
    else if (/ocorr|crime|fato|tipo|classif|indicador|delito/.test(k)) out.push(i);
  });
  return nat.length ? nat : out;   // havendo coluna de natureza, só ela decide (textos livres podem citar "recuperado", "km 155"...)
}
/**
 * 1 = furto, 2 = roubo, 3 = furto/roubo sem natureza identificada, -1 = recuperação/localização (ignorado), -2 = operação policial.
 * Reconhece o texto (FURTO, ROUBO) e os códigos do REDS/Código Penal (C01155 / art. 155 = furto; C01157 / art. 157 = roubo).
 */
function naturezaIfrv_(row, cols) {
  const txt = (cols && cols.length ? cols.map(i => row[i]) : row).map(v => String(v == null ? '' : v)).join(' ').toUpperCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/RECUPERA|LOCALIZA(CAO|DO)|ENCONTRAD/.test(txt)) return -1;
  if (/\bOPERA(CAO|COES)\b|\bY\d{5}\b/.test(txt)) return -2;   // operação policial ("operação de combate a furto/roubo") não é o crime
  const roubo = /ROUB|C0?1\.?157|ART\.?\s*157/.test(txt), furto = /FURT|C0?1\.?155|ART\.?\s*155/.test(txt);
  if (roubo) return 2;
  if (furto) return 1;
  return 3;
}

/** Logradouro que é rodovia (BR 381, MG-050, MGC 135, LMG 808, AMG 0100...). */
function rodoviaOk_(s) { return /^\s*(BR|MG|MGC|LMG|AMG|CMG|MGT)\s*[-\/]?\s*\d{2,4}\b/i.test(String(s || '')); }

/* ---------- volume de tráfego (VMD) ---------- */
/** "BR-381", "BR 381", "br381" → "BR381"; só números → "381". */
function rodKey_(s) {
  const u = String(s || '').toUpperCase(), m = u.match(/([A-Z]{2,4})\s*[-\/ ]?\s*0*(\d{1,4})/);
  if (m) return m[1] + m[2];
  const d = u.match(/\d{2,4}/); return d ? String(Number(d[0])) : '';
}
/**
 * Aba VOLUME_TRAFEGO: Rodovia | Km inicial | Km final | VMD (volume médio diário) | Ano (opcional) | Fonte (opcional).
 * Cada acidente recebe o VMD do trecho da mesma rodovia que contém o seu km (o ano mais recente, se houver vários).
 */
function volumeTrafego_(ss) {
  const vazio = { n: 0, at: () => null, info: { aba: false } };
  const sh = findSheet_(ss, CFG.VOLUME_SHEETS);
  if (!sh || sh.getLastRow() < 2) return vazio;
  const hit = cacheGet_('vmd_' + sh.getLastRow() + '_' + sh.getLastColumn());
  let rows = hit;
  if (!rows) {
    const vals = sh.getDataRange().getValues(), nk = s => key_(s).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const al = { rod: ['rodovia', 'br', 'rod', 'via'], ini: ['km inicial', 'km inicio', 'km ini', 'inicio', 'km de', 'km inicial trecho'],
      fim: ['km final', 'km fim', 'fim', 'km ate', 'km final trecho'], vmd: ['vmd', 'vmda', 'vdm', 'volume medio diario', 'volume', 'volume diario', 'vmd anual'], ano: ['ano'] };
    let hr = -1, col = {};
    for (let r = 0; r < Math.min(10, vals.length) && hr < 0; r++) {
      const h = vals[r].map(nk), c = {};
      Object.keys(al).forEach(k => { c[k] = h.findIndex(x => al[k].indexOf(x) >= 0); });
      if (c.vmd < 0) c.vmd = h.findIndex(x => /^(vmd|volume)/.test(x));
      if (c.rod >= 0 && c.vmd >= 0 && c.ini >= 0) { hr = r; col = c; }
    }
    if (hr < 0) return { n: 0, at: () => null, info: { aba: true, erro: 'Cabeçalho não reconhecido: use Rodovia, Km inicial, Km final e VMD.' } };
    rows = [];
    for (let r = hr + 1; r < vals.length; r++) {
      const v = vals[r], rod = rodKey_(v[col.rod]), ini = number_(v[col.ini]), fim = col.fim >= 0 ? number_(v[col.fim]) : null, vmd = number_(v[col.vmd]);
      if (!rod || ini === null || !vmd || vmd <= 0) continue;
      rows.push([rod, Math.min(ini, fim === null ? ini : fim), Math.max(ini, fim === null ? ini : fim), vmd, col.ano >= 0 ? Number(v[col.ano]) || 0 : 0]);
    }
    cacheSet_('vmd_' + sh.getLastRow() + '_' + sh.getLastColumn(), rows, 1800);
  }
  const byRod = {};
  rows.forEach(r => (byRod[r[0]] = byRod[r[0]] || []).push(r));
  const numOnly = {};   // "381" → trechos de qualquer prefixo com esse número
  rows.forEach(r => { const n = r[0].replace(/^[A-Z]+/, ''); (numOnly[n] = numOnly[n] || []).push(r); });
  const at = (rd, km) => {
    if (!rd || !km) return null;
    const k = rodKey_(rd), list = byRod[k] || numOnly[k.replace(/^[A-Z]+/, '')] || [];
    const x = (km[0] + km[1]) / 2;
    let best = null;
    list.forEach(r => { if (x >= r[1] - 0.5 && x <= r[2] + 0.5 && (!best || r[4] > best[4])) best = r; });
    return best ? best[3] : null;
  };
  return { n: rows.length, at: at, info: { aba: true, trechos: rows.length } };
}

/** Rotas de acesso (principal + alternativas) da origem até um ponto: atendimento a acidente. */
function rotasAcesso(req) {
  req = req || {};
  const o = req.origem, d = req.destino;
  if (!o || !d) return { ok: false, motivo: 'Origem ou destino ausente' };
  const cacheKey = 'alt_' + digest_(JSON.stringify(req));
  const hit = cacheGet_(cacheKey);
  if (hit) return hit;
  try {
    const df = Maps.newDirectionFinder().setLanguage('pt-BR').setRegion('br')
      .setMode(Maps.DirectionFinder.Mode.DRIVING).setAlternatives(true);
    if (isFinite(o.lat)) df.setOrigin(o.lat, o.lng); else df.setOrigin(String(o.nome) + ', ' + CFG.UF + ', Brasil');
    df.setDestination(d.lat, d.lng);
    const res = df.getDirections();
    if (!res || res.status !== 'OK') return { ok: false, motivo: res && res.status };
    const out = {
      ok: true,
      rotas: res.routes.slice(0, 3).map(rt => ({
        via: rt.summary || '',
        km: round_(rt.legs.reduce((a, l) => a + l.distance.value, 0) / 1000, 1),
        min: Math.round(rt.legs.reduce((a, l) => a + l.duration.value, 0) / 60),
        path: pairs_(Maps.decodePolyline(rt.overview_polyline.points)),
        avisos: rt.warnings || []
      }))
    };
    cacheSet_(cacheKey, out, 21600);
    return out;
  } catch (e) {
    return { ok: false, motivo: String(e && e.message || e) };
  }
}

/**
 * Bloqueios, estrangulamentos, acidentes e congestionamentos dentro da área.
 * Fontes: aba BLOQUEIOS/ALERTAS (manual) e, se configurado, o feed do Waze for Cities
 * (Propriedades do script ▸ WAZE_FEED_URL).
 */
function getAlertasVia(bounds) {
  const inBox = (lat, lng) => !bounds || (lat >= bounds[0][0] - 0.2 && lat <= bounds[1][0] + 0.2 &&
    lng >= bounds[0][1] - 0.2 && lng <= bounds[1][1] + 0.2);
  const out = { alertas: [], congestionamentos: [], fontes: [] };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = findSheet_(ss, CFG.ALERT_SHEETS);
  if (sheet) {
    const t = readTable_(sheet);
    const c = t.columns;
    t.rows.forEach(r => {
      let lat = null, lng = null;
      if (c.lat >= 0 && c.lng >= 0) { lat = coord_(r[c.lat], 90); lng = coord_(r[c.lng], 180); }
      else if (c.coord >= 0) { const x = splitCoord_(r[c.coord]); lat = x[0]; lng = x[1]; }
      if (lat == null || lng == null || !inBox(lat, lng)) return;
      out.alertas.push({
        lat: lat, lng: lng,
        tipo: c.tipo >= 0 ? String(r[c.tipo] || '').trim() : 'Alerta',
        desc: c.descricao >= 0 ? String(r[c.descricao] || '').trim() : '',
        via: c.rodovia >= 0 ? String(r[c.rodovia] || '').trim() : '',
        fonte: 'Planilha'
      });
    });
    out.fontes.push('aba ' + sheet.getName());
  }
  const url = PropertiesService.getScriptProperties().getProperty('WAZE_FEED_URL');
  if (url) {
    try {
      const feed = JSON.parse(UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText());
      (feed.alerts || []).forEach(a => {
        const lat = a.location && a.location.y, lng = a.location && a.location.x;
        if (!isFinite(lat) || !inBox(lat, lng)) return;
        out.alertas.push({ lat: lat, lng: lng, tipo: wazeType_(a.type, a.subtype),
          desc: a.reportDescription || '', via: a.street || '', fonte: 'Waze' });
      });
      (feed.jams || []).forEach(j => {
        const path = (j.line || []).map(p => [p.y, p.x]);
        if (!path.length || !inBox(path[0][0], path[0][1])) return;
        out.congestionamentos.push({ path: path, via: j.street || '', nivel: j.level || 0,
          atrasoMin: Math.round((j.delay || 0) / 60), km: round_((j.length || 0) / 1000, 1) });
      });
      out.fontes.push('Waze for Cities');
    } catch (e) { out.fontes.push('Waze indisponível (' + (e.message || e) + ')'); }
  }
  return out;
}

/** Limpa o cache (rode pelo editor após alterar a planilha). */
function limparCache() {
  CacheService.getScriptCache().removeAll(['options', 'ctx'].map(k => CFG.CACHE_PREFIX + k));
}

/** Diagnóstico: rode pelo editor (Executar ▸ diagnosticarPlanilha) e veja o Log. */
function diagnosticarPlanilha() {
  limparCache();
  const ctx = loadContext_();
  const report = ctx.sheetsInfo.slice();
  TYPES.forEach(t => report.push(t.toUpperCase() + ': ' + ctx.options[t].length + ' opções → ' + ctx.options[t].slice(0, 12).join(', ')));
  report.push('Municípios com fração vinculada: ' + Object.keys(ctx.cities).filter(k => Object.keys(ctx.cities[k].fracs).length).length);
  report.push('Frações com código: ' + Object.keys(ctx.codeToFrac).length);
  const rows = planoRows_(SpreadsheetApp.getActiveSpreadsheet(), ctx);
  if (rows.length) { const c = resumoCalibracao_(rows, planoCache_().map); report.push('Plano rodoviário: ' + c.trechos + ' trechos · calibrados ' + c.ok + ' · revisar ' + c.revisar + ' · falha ' + c.falha + ' · sem calibrar ' + c.semCalibrar); }
  if (municipiosMG_()) {
    const fu = Object.keys(MUNI_.fundidos), rj = Object.keys(MUNI_.rejeitados);
    report.push('Municípios: lista oficial do IBGE (' + Object.keys(MUNI_.mapa).length + ' em MG) · ' + (ctx.options.cidade || []).length + ' no filtro.');
    if (fu.length) report.push('Grafias unificadas no nome oficial (' + fu.length + '): ' + fu.map(x => x + ' → ' + MUNI_.fundidos[x]).join('; '));
    if (rj.length) report.push('Nomes descartados por não serem municípios de MG (' + rj.length + '): ' + rj.join('; '));
  } else report.push('Municípios: lista oficial do IBGE indisponível (sem acesso a servicodados.ibge.gov.br); os nomes são usados como estão na planilha.');
  const ifrv = findSheet_(SpreadsheetApp.getActiveSpreadsheet(), CFG.IFRV_SHEETS);
  if (ifrv) {
    const tb = readTable_(ifrv, { fracCodes: ctx.codeToFrac }), nc = naturezaCols_(tb), cnt = { 1: 0, 2: 0, 3: 0, '-1': 0 };
    tb.rows.forEach(r => cnt[naturezaIfrv_(r, nc)]++);
    report.push('IFRV: ' + tb.rows.length + ' linhas · furtos ' + cnt[1] + ' · roubos ' + cnt[2] + ' · sem natureza ' + cnt[3] + ' · recuperações ignoradas ' + cnt['-1'] +
      ' · colunas: ' + Object.keys(tb.columns).filter(k => tb.columns[k] >= 0).map(k => k + '=' + tb.headers[tb.columns[k]]).join(', ') +
      ' · natureza lida em: ' + (nc.map(i => tb.headers[i]).join(', ') || 'todas as colunas'));
  } else report.push('IFRV: aba não encontrada (nomes aceitos: ' + CFG.IFRV_SHEETS.join(', ') + ').');
  const op = operSheet_(SpreadsheetApp.getActiveSpreadsheet());
  if (op) {
    const t = readTable_(op, { maxRows: 1, extra: OPER_EXTRA }), xc = t.extraCols;
    report.push('OPERACOES: aba "' + op.getName() + '" · ' + Math.max(0, op.getLastRow() - t.headerRow) + ' linhas · colunas: ' +
      Object.keys(xc).filter(k => xc[k] >= 0).map(k => k + '=' + t.headers[xc[k]]).concat(['lat', 'lng', 'data', 'hora'].filter(k => t.columns[k] >= 0).map(k => k + '=' + t.headers[t.columns[k]])).join(', ') +
      (findSheet_(SpreadsheetApp.getActiveSpreadsheet(), CFG.IFRV_SHEETS) ? '' : ' · também usada para furtos/roubos (sem aba IFRV)'));
  } else report.push('OPERACOES: aba não encontrada (Gestão ▸ Operações fica sem dados).');
  ctx.warnings.forEach(w => report.push('AVISO: ' + w));
  Logger.log(report.join('\n'));
  return report;
}

/* ======================================================================= */
/*  Contexto: dicionário, ARTICULACAO, município → frações                 */
/* ======================================================================= */

function loadContext_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const warnings = [], sheetsInfo = [];
  const labels = {}; TYPES.forEach(t => labels[t] = Object.create(null));
  const cities = Object.create(null);     // chave do município → {nome, rpm, rpmFrac, fracs}
  const codeToFrac = Object.create(null); // código da fração → {cia, pelotao, grupamento, rpm, sede}
  const loose = Object.create(null);      // tuplas sem município

  const addCity = (name, rpm, f) => {
    name = cityName_(name);
    if (!name) return;
    const k = key_(name);
    const c = cities[k] || (cities[k] = { nome: name, rpm: '', rpmFrac: '', fracs: {} });
    if (rpm && !c.rpm) c.rpm = rpm;
    if (f && FRAC.some(t => f[t])) {
      const fk = FRAC.map(t => f[t] || '').join('|');
      const prev = c.fracs[fk];
      c.fracs[fk] = { cia: f.cia || '', pelotao: f.pelotao || '', grupamento: f.grupamento || '', sede: (prev && prev.sede) || f.sede || '',
                      sedes: Object.assign({}, f.sedes || {}, (prev && prev.sedes) || {}) };
      if (f.rpm && !c.rpmFrac) c.rpmFrac = f.rpm;
    }
  };

  // 1) Dicionário explícito (opcional): Tipo | Código | Nome oficial
  const dict = findSheet_(ss, CFG.DICTIONARY_SHEETS);
  readDictionary_(ss).forEach(row => {
    const type = typeKey_(row[0]);
    const code = String(row[1] || '').trim();
    const name = strictName_(row[2], type);
    if (type && code && name) { labels[type][code] = name; codeVariants_(code).forEach(k => labels[type][k] = name); }
  });

  // 2) ARTICULACAO
  const art = findSheet_(ss, CFG.ARTICULACAO_SHEETS);
  if (art) {
    sheetsInfo.push(parseArticulacao_(art, codeToFrac, addCity));
  } else {
    warnings.push('Aba "ARTICULACAO" não encontrada: a área de responsabilidade das frações será deduzida das demais abas.');
  }

  // 3) Demais abas com hierarquia/município
  // O PLANO_RODOVIARIO descreve trechos de rodovia; não define a hierarquia das frações.
  // OPERACOES: a unidade que atuou não define a área de responsabilidade (operações em apoio a outras frações).
  const skip = [dict, art, findSheet_(ss, CFG.ALERT_SHEETS), findSheet_(ss, CFG.PLANO_SHEETS), operSheet_(ss)].filter(Boolean).map(s => s.getSheetId());
  const tables = [];
  ss.getSheets().forEach(sheet => {
    if (skip.indexOf(sheet.getSheetId()) >= 0 || /^_/.test(sheet.getName())) return;
    const t = readTable_(sheet, { fields: TYPES.concat(['fracao', 'sede']), fracCodes: codeToFrac });
    sheetsInfo.push(describeTable_(sheet, t));
    const useful = TYPES.some(type => hasSource_(t, type)) || t.codeColumns.fracao >= 0;
    if (useful) tables.push(t);
  });
  // 3a) Código ↔ nome na mesma linha (ex.: ANEXO_A: MUNICIPIO + COD - IBGE + COD MUN REDS).
  tables.forEach(t => TYPES.forEach(type => {
    const nc = t.columns[type], cols = t.codeLists[type] || [];
    if (nc < 0 || !cols.length) return;
    t.rows.forEach(r => {
      const name = strictName_(r[nc], type);
      if (name) cols.forEach(c => codeVariants_(r[c]).forEach(k => { if (!labels[type][k]) labels[type][k] = name; }));
    });
  }));
  // 3b) Município → frações e RPM.
  tables.forEach(t => {
    t.rows.forEach(r => {
      const v = rowOwn_(r, t, { labels: labels, codeToFrac: codeToFrac });
      if (v.cidade) addCity(v.cidade, v.rpm, v);
      else if (HIER.some(x => v[x])) {
        const tu = [v.rpm, v.cia, v.pelotao, v.grupamento, '', v.sede || ''];
        loose[tu.join('|')] = tu;
      }
    });
  });

  // Remove frações "incompletas" quando o mesmo município tem a versão detalhada.
  Object.keys(cities).forEach(k => {
    const fr = cities[k].fracs, keys = Object.keys(fr);
    keys.forEach(a => {
      const fa = fr[a];
      const covered = keys.some(b => b !== a && fr[b] && FRAC.every(t => !fa[t] || fa[t] === fr[b][t]));
      if (covered) delete fr[a];
    });
  });

  // Tuplas para a cascata no navegador.
  const tuples = [];
  Object.keys(cities).forEach(k => {
    const c = cities[k], rpm = c.rpm || c.rpmFrac || '';
    const fr = Object.keys(c.fracs).map(x => c.fracs[x]);
    if (!fr.length) tuples.push([rpm, '', '', '', c.nome, '']);
    fr.forEach(f => tuples.push([rpm, f.cia, f.pelotao, f.grupamento, c.nome, f.sede || '']));
  });
  Object.keys(loose).forEach(k => tuples.push(loose[k]));

  const options = {};
  TYPES.forEach((type, i) => {
    const set = Object.create(null);
    tuples.forEach(t => { if (t[i]) set[key_(t[i])] = t[i]; });
    options[type] = Object.keys(set).map(k => set[k]).sort(sortPt_);
  });
  const nice = { rpm: 'RPM', cia: 'Companhia', pelotao: 'Pelotão', grupamento: 'Grupamento', cidade: 'Município' };
  TYPES.forEach(type => {
    if (options[type].length || type === 'rpm') return;
    if (type === 'rpm') warnings.push('RPM: nenhuma aba traz a RPM de cada município (ex.: "1ª RPM"). ' +
      'Inclua uma coluna "RPM" na aba de municípios (ANEXO_A, uma linha por município) para habilitar o filtro.');
    else warnings.push(nice[type] + ': nenhum valor válido encontrado.');
  });

  cacheSet_('ctx', { labels: labels, cities: cities, codeToFrac: codeToFrac });
  const semCidade = Object.keys(cities).length;
  return { labels: labels, cities: cities, codeToFrac: codeToFrac, tuples: tuples, options: options, municipios: semCidade,
           warnings: warnings, sheetsInfo: sheetsInfo };
}

/**
 * ARTICULACAO: aceita uma ou várias tabelas lado a lado (separadas por coluna vazia
 * ou pela repetição de um campo). Em cada linha procura: código da fração,
 * RPM/Cia/Pel/Gp (colunas próprias ou texto da coluna "Fração"), município e sede.
 * Linhas só com município + código herdam a fração pelo código (cruzamento).
 */
function parseArticulacao_(sheet, codeToFrac, addCity) {
  const vals = sheet.getDataRange().getDisplayValues();
  if (vals.length < 2) return '"' + sheet.getName() + '" vazia';
  let hr = 0, bestHits = 0;
  for (let i = 0; i < Math.min(CFG.HEADER_SCAN_ROWS, vals.length); i++) {
    const hits = vals[i].filter(h => articRole_(h)).length;
    if (hits > bestHits) { bestHits = hits; hr = i; }
  }
  const blocks = [];
  let cur = null;
  vals[hr].forEach((h, c) => {
    if (!String(h).trim()) { cur = null; return; }
    const role = articRole_(h);
    if (!role) return;
    if (role === 'cidade' && cur && cur.cidade) { cur.cidade.push(c); return; } // vários municípios por linha
    if (!cur || cur[role] !== undefined) { cur = {}; blocks.push(cur); }
    cur[role] = role === 'cidade' ? [c] : c;
  });

  const recs = [];
  const lastFrac = blocks.map(() => null);
  for (let i = hr + 1; i < vals.length; i++) {
    const row = vals[i];
    blocks.forEach((b, bi) => {
      const tuple = {};
      HIER.forEach(t => {
        let v = b[t] !== undefined ? strictName_(row[b[t]], t) : '';
        if (!v && b.fracao !== undefined) v = extractHier_(row[b.fracao], t);
        HIER.forEach(o => { if (!v && o !== t && b[o] !== undefined) v = extractHier_(row[b[o]], t); });
        tuple[t] = v;
      });
      const code = b.code !== undefined ? codeKey_(row[b.code]) : '';
      const upperSedes = [];
      const cityList = [];
      (b.cidade || []).forEach(c => String(row[c] || '').split(/\s*[;,\n]\s*|\s+e\s+/).forEach(x => {
        const n = cityName_(x); if (n) cityList.push(n);
      }));
      let sede = b.sede !== undefined ? cityName_(row[b.sede]) : '';
      ['grupamento', 'pelotao', 'cia'].forEach(lv => {
        if (!sede && b['sede_' + lv] !== undefined && tuple[lv]) sede = cityName_(row[b['sede_' + lv]]);
      });
      ['cia', 'pelotao', 'grupamento'].forEach(lv => {  // sedes de níveis superiores também são atendidas
        const c = b['sede_' + lv] !== undefined ? cityName_(row[b['sede_' + lv]]) : '';
        if (c && tuple[lv]) upperSedes.push([c, lv]);
      });
      if (!sede && b.fracao !== undefined) sede = sedeFromText_(row[b.fracao]);
      // Linha que define a fração (com código) e um só município: esse município é a sede.
      if (!sede && code && cityList.length === 1) sede = cityList[0];
      tuple.sedes = {};
      FRAC.forEach(lv => { if (b['sede_' + lv] !== undefined && tuple[lv]) { const c = cityName_(row[b['sede_' + lv]]); if (c) tuple.sedes[lv] = c; } });
      let has = FRAC.some(t => tuple[t]);
      if (has) { tuple.sede = sede; lastFrac[bi] = tuple; }
      else if (!code && cityList.length && lastFrac[bi]) {
        // Célula da fração mesclada/em branco: herda a fração da linha de cima.
        Object.assign(tuple, lastFrac[bi], { rpm: tuple.rpm || '' });
        has = true;
      }
      if (code && has) {
        const prev = codeToFrac[code] || {};
        HIER.concat(['sede']).forEach(t => { if (!prev[t] && tuple[t]) prev[t] = tuple[t]; });
        prev.sedes = Object.assign({}, tuple.sedes || {}, prev.sedes || {});
        codeToFrac[code] = prev;
      }
      if (!cityList.length) cityList.push('');
      cityList.forEach(city => {
        if (code || has || city || sede) recs.push({ code: code, tuple: tuple, has: has, city: city, sede: sede });
      });
      upperSedes.forEach(x => {
        const f = { cia: tuple.cia, pelotao: x[1] === 'cia' ? '' : tuple.pelotao, grupamento: '', sede: x[0] };
        recs.push({ code: '', tuple: f, has: true, city: x[0], sede: x[0] });
      });
    });
  }
  let served = 0;
  recs.forEach(rec => {
    let f = rec.has ? rec.tuple : (rec.code ? codeToFrac[rec.code] : null);
    if (f && rec.code && codeToFrac[rec.code]) {
      const full = codeToFrac[rec.code];
      f = Object.assign({}, f);
      FRAC.concat(['sede', 'rpm']).forEach(t => { if (!f[t] && full[t]) f[t] = full[t]; });
      f.sedes = Object.assign({}, full.sedes || {}, f.sedes || {});
    }
    if (rec.city) { addCity(rec.city, rec.tuple.rpm, f); if (f) served++; }
    const sede = rec.sede || (f && f.sede);
    if (sede && f) addCity(sede, rec.city ? '' : rec.tuple.rpm, f);
  });
  const roles = blocks.map(b => '[' + Object.keys(b).map(k => k + '=' + [].concat(b[k]).map(c => vals[hr][c]).join('+')).join(', ') + ']').join(' ');
  return '"' + sheet.getName() + '" (ARTICULACAO, cabeçalho linha ' + (hr + 1) + ') ' + roles +
    ' → ' + Object.keys(codeToFrac).length + ' frações com código, ' + served + ' vínculos município→fração';
}

function articRole_(h) {
  const n = key_(h).replace(/[^a-z0-9]+/g, ' ').trim();
  if (!n || n.length > 60) return '';
  const tokens = n.split(' ');
  const isCode = tokens.some(w => CODE_WORDS.indexOf(w) >= 0);
  const field = bestField_(n);
  if (isSedeHeader_(tokens)) return 'sede_' + sedeLevel_(tokens);
  if (tokens.indexOf('sede') >= 0) return 'sede';
  if (tokens.indexOf('ibge') >= 0 || (isCode && field === 'cidade')) return 'cidadeCode';
  if (tokens.indexOf('reds') >= 0) return '';
  if (isCode) return field === 'cidade' ? 'cidadeCode' : 'code';
  if (tokens.some(w => ['fracao', 'fracoes', 'unidade', 'ueop', 'subunidade', 'lotacao'].indexOf(w) >= 0)) return 'fracao';
  return ['cidade', 'rpm', 'cia', 'pelotao', 'grupamento', 'fracao'].indexOf(field) >= 0 ? field : '';
}

/** Valores próprios da linha (colunas, códigos de fração, texto combinado). */
function rowOwn_(r, table, ctx) {
  const v = {};
  TYPES.forEach(t => v[t] = cellName_(r, table, t, ctx.labels));
  v.sede = table.columns.sede >= 0 ? cityName_(r[table.columns.sede]) : '';
  const cc = table.codeColumns.fracao;
  if (cc >= 0 && ctx.codeToFrac) {
    const f = ctx.codeToFrac[codeKey_(r[cc])];
    if (f) { HIER.forEach(t => { if (!v[t] && f[t]) v[t] = f[t]; }); if (!v.sede) v.sede = f.sede || ''; }
  }
  return v;
}

/** Frações candidatas de um registro: as próprias, completadas pela área do município. */
function candidates_(v, city) {
  const cityFr = city ? Object.keys(city.fracs).map(k => city.fracs[k]) : [];
  if (!FRAC.some(t => v[t])) return cityFr;
  const own = { cia: v.cia, pelotao: v.pelotao, grupamento: v.grupamento, sede: v.sede || '' };
  const compat = cityFr.filter(f => FRAC.every(t => !own[t] || key_(own[t]) === key_(f[t])));
  return compat.length ? compat : [own];
}
function matchFrac_(f, sel) {
  if (sel.cia && key_(f.cia) !== sel.cia) return false;
  if (sel.pelotao && key_([f.cia, f.pelotao].filter(Boolean).join(JOIN)) !== sel.pelotao) return false;
  if (sel.grupamento && key_([f.cia, f.pelotao, f.grupamento].filter(Boolean).join(JOIN)) !== sel.grupamento) return false;
  return true;
}
function fracLabel_(f) { return [f.cia, f.pelotao, f.grupamento].filter(Boolean).join(' / '); }

function hasSource_(t, type) {
  return t.columns[type] >= 0 || t.codeColumns[type] >= 0 || (t.extract && t.extract[type] >= 0);
}
/** Nome válido: coluna de nome → código traduzido → extração de texto combinado. */
function cellName_(r, table, type, labels) {
  const nc = table.columns[type], cc = table.codeColumns[type], xc = table.extract ? table.extract[type] : -1;
  let v = nc >= 0 ? nameFrom_(r[nc], type, labels) : '';
  if (!v) {
    const cols = (table.codeLists && table.codeLists[type] && table.codeLists[type].length) ? table.codeLists[type] : (cc >= 0 ? [cc] : []);
    for (let i = 0; i < cols.length && !v; i++) { const l = lookupCode_(labels[type], r[cols[i]]); if (l) v = strictName_(l, type); }
  }
  if (!v && xc >= 0) v = extractHier_(r[xc], type);
  return v;
}
function codeVariants_(raw) {
  const k = codeKey_(raw);
  if (!k) return [];
  return /^\d{7}$/.test(k) ? [k, k.slice(0, 6)] : [k];
}
function lookupCode_(map, raw) {
  const ks = codeVariants_(raw);
  for (let i = 0; i < ks.length; i++) if (map[ks[i]]) return map[ks[i]];
  return '';
}
function nameFrom_(raw, type, labels) {
  const s = cellStr_(raw);
  if (!s) return '';
  const l = labels && labels[type] && labels[type][s];
  return strictName_(l || s, type);
}

/* ======================================================================= */
/*  Leitura de abas por cabeçalho (+ validação e detecção pelo conteúdo)   */
/* ======================================================================= */

function readTable_(sheet, opts) {
  opts = opts || {};
  const table = { name: sheet.getName(), headers: [], headerRow: 0, rows: [], rejected: {},
    columns: emptyColumns_(), codeColumns: emptyColumns_(), codeLists: {}, extract: emptyColumns_() };
  const lastRow = sheet.getLastRow(), lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return table;

  const scan = sheet.getRange(1, 1, Math.min(CFG.HEADER_SCAN_ROWS, lastRow), lastCol).getDisplayValues();
  let best = { row: 0, hits: 0, map: mapHeaders_([]) };
  scan.forEach((hdr, i) => {
    const m = mapHeaders_(hdr);
    const hits = Object.keys(m.columns).filter(k => m.columns[k] >= 0 || m.codeColumns[k] >= 0).length;
    if (hits > best.hits) best = { row: i, hits: hits, map: m };
  });
  table.headerRow = best.row + 1;
  table.headers = scan[best.row];
  table.columns = best.map.columns;
  table.codeColumns = best.map.codeColumns;
  table.codeLists = best.map.codeLists;

  const firstData = best.row + 2;
  let nRows = lastRow - firstData + 1;
  if (opts.maxRows) nRows = Math.min(nRows, opts.maxRows);
  if (nRows < 1) return table;

  const sample = sheet.getRange(firstData, 1, Math.min(nRows, CFG.SAMPLE_ROWS), lastCol).getValues();
  const validRatio = (c, fn) => {
    let filled = 0, ok = 0;
    sample.forEach(r => { const s = cellStr_(r[c]); if (!s) return; filled++; if (fn(r[c])) ok++; });
    return filled ? ok / filled : 0;
  };

  // Colunas de RPM/Cia/Pel/Gp/Município com conteúdo inválido (ex.: "Sim/Não", "#######") são descartadas.
  TYPES.forEach(t => {
    const c = table.columns[t];
    if (c >= 0 && validRatio(c, v => strictName_(v, t)) < 0.3) { table.rejected[t] = table.headers[c]; table.columns[t] = -1; }
  });

  // RPM/Cia/Pel/Gp sem coluna válida: procura pelo conteúdo.
  const used = Object.keys(table.columns).map(k => table.columns[k]).filter(c => c >= 0);
  HIER.filter(t => table.columns[t] < 0 && table.codeColumns[t] < 0).forEach(type => {
    let bestCol = -1, bestScore = 0;
    for (let c = 0; c < lastCol; c++) {
      const ratio = validRatio(c, v => extractHier_(v, type));
      if (ratio < 0.3) continue;
      let score = ratio;
      if (c === table.columns.fracao) score += 0.3;
      if (used.indexOf(c) < 0) score += 0.1;
      if (score > bestScore) { bestScore = score; bestCol = c; }
    }
    table.extract[type] = bestCol;
  });

  // Código da fração sem cabeçalho claro: coluna cujos valores são códigos da ARTICULACAO.
  if (opts.fracCodes && Object.keys(opts.fracCodes).length && table.codeColumns.fracao < 0) {
    const set = opts.fracCodes;
    let bestCol = -1, bestR = 0;
    for (let c = 0; c < lastCol; c++) {
      if (used.indexOf(c) >= 0) continue;
      const ratio = validRatio(c, v => !!set[codeKey_(v)]);
      if (ratio >= 0.5 && ratio > bestR) { bestR = ratio; bestCol = c; }
    }
    table.codeColumns.fracao = bestCol;
  }

  const wanted = [];
  table.extraCols = {};
  if (opts.extra) Object.keys(opts.extra).forEach(k => {
    const i = table.headers.findIndex(h => opts.extra[k].test(key_(h).replace(/[^a-z0-9]+/g, ' ').trim()));
    table.extraCols[k] = i; if (i >= 0) wanted.push(i);
  });
  Object.keys(table.columns).forEach(k => {
    if (opts.fields && opts.fields.indexOf(k) < 0) return;
    [table.columns[k], table.codeColumns[k], table.extract[k]].concat(table.codeLists[k] || []).forEach(c => { if (c >= 0) wanted.push(c); });
  });
  if (!wanted.length) return table;
  const minC = Math.min.apply(null, wanted), maxC = Math.max.apply(null, wanted);
  table.rows = sheet.getRange(firstData, minC + 1, nRows, maxC - minC + 1).getValues();
  const shift = m => { const o = {}; Object.keys(m).forEach(k => o[k] = m[k] >= minC && m[k] <= maxC ? m[k] - minC : -1); return o; };
  table.allHeaders = table.headers;
  table.headers = table.headers.slice(minC, maxC + 1);
  table.columns = shift(table.columns);
  table.codeColumns = shift(table.codeColumns);
  table.extract = shift(table.extract);
  table.extraCols = shift(table.extraCols);
  Object.keys(table.codeLists).forEach(k => { table.codeLists[k] = table.codeLists[k].filter(c => c >= minC && c <= maxC).map(c => c - minC); });
  return table;
}

function findStvTable_(ss, fracCodes) {
  const hasCoords = t => (t.columns.lat >= 0 && t.columns.lng >= 0) || t.columns.coord >= 0;
  const named = findSheet_(ss, CFG.STV_SHEETS);
  if (named) { const t = readTable_(named, { fracCodes: fracCodes }); if (hasCoords(t) && t.rows.length) return { sheet: named, table: t }; }
  let best = null;
  const ifrv = findSheet_(ss, CFG.IFRV_SHEETS), oper = operSheet_(ss);
  ss.getSheets().forEach(sh => {
    if (named && sh.getSheetId() === named.getSheetId()) return;
    if (ifrv && sh.getSheetId() === ifrv.getSheetId()) return;   // furtos/roubos: fonte própria
    if (oper && sh.getSheetId() === oper.getSheetId()) return;   // operações: fonte própria
    if (/^_/.test(sh.getName())) return;                             // abas internas (cópias, cache)
    const head = readTable_(sh, { maxRows: 1 });
    if (!hasCoords(head)) return;
    if (!best || sh.getLastRow() > best.getLastRow()) best = sh;
  });
  return best ? { sheet: best, table: readTable_(best, { fracCodes: fracCodes }) } : null;
}

function describeTable_(sheet, t) {
  const hdr = (t.allHeaders || t.headers).map(h => String(h).trim()).filter(String).slice(0, 40);
  const found = TYPES.filter(type => hasSource_(t, type))
    .map(type => type + (t.columns[type] < 0 && t.codeColumns[type] < 0 ? '(pelo conteúdo)' : ''));
  if (t.codeColumns.fracao >= 0) found.push('código da fração');
  const rej = Object.keys(t.rejected || {}).map(k => k + ' ignorada ("' + t.rejected[k] + '": valores inválidos)');
  return '"' + sheet.getName() + '" [linha ' + t.headerRow + ': ' + (hdr.join(', ') || 'vazia') + '] → ' +
    (found.length ? 'reconhecido: ' + found.join(', ') : 'nada reconhecido') + (rej.length ? '; ' + rej.join('; ') : '');
}

function bestField_(h) {
  const tokens = h.split(' ');
  let bestField = null, bestScore = 0;
  Object.keys(FIELD_ALIASES).forEach(f => {
    FIELD_ALIASES[f].forEach(alias => {
      let s = 0;
      if (h === alias) s = 3;
      else if (containsWords_(tokens, alias.split(' '))) s = alias.length > 3 ? 2 : 1;
      if (s > bestScore) { bestScore = s; bestField = f; }
    });
  });
  return bestField;
}

/** Associa cada campo à melhor coluna do cabeçalho, separando colunas de nome e de código. */
function mapHeaders_(headerRow) {
  const columns = emptyColumns_(), codeColumns = emptyColumns_(), codeLists = {};
  const score = {}, codeScore = {};
  headerRow.forEach((raw, idx) => {
    const h = key_(raw).replace(/[^a-z0-9]+/g, ' ').trim();
    if (!h || h.length > 60) return;
    const tokens = h.split(' ');
    const isCode = tokens.some(w => CODE_WORDS.indexOf(w) >= 0);
    const isName = tokens.some(w => NAME_WORDS.indexOf(w) >= 0);
    let field = bestField_(h);
    if (!field) return;
    if (tokens.indexOf('sede') >= 0 || isSedeHeader_(tokens)) field = 'sede';
    const codeable = TYPES.indexOf(field) >= 0 || field === 'fracao';
    const target = isCode && !isName && codeable ? codeColumns : columns;
    if (target === codeColumns) (codeLists[field] = codeLists[field] || []).push(idx);
    const board = target === columns ? score : codeScore;
    const s = (FIELD_ALIASES[field].indexOf(h) >= 0 ? 4 : 2) + (isName ? 1 : 0);
    if (board[field] === undefined || s > board[field]) { board[field] = s; target[field] = idx; }
    // "Data/Hora" serve para os dois campos.
    if (tokens.indexOf('data') >= 0 && tokens.indexOf('hora') >= 0) {
      ['data', 'hora'].forEach(f => { if (columns[f] < 0) columns[f] = idx; });
    }
  });
  if (columns.hora < 0 && columns.data >= 0) columns.hora = columns.data; // data com horário
  return { columns: columns, codeColumns: codeColumns, codeLists: codeLists };
}

/** "CIA - MUNICÍPIO", "Pelotão - Município": município-sede da fração, não nome de fração. */
function isSedeHeader_(tokens) {
  const city = tokens.some(w => ['municipio', 'cidade', 'sede'].indexOf(w) >= 0);
  const hier = tokens.some(w => ['cia', 'companhia', 'pelotao', 'pel', 'grupamento', 'gp'].indexOf(w) >= 0);
  return city && hier;
}
function sedeLevel_(tokens) {
  if (tokens.some(w => w === 'grupamento' || w === 'gp')) return 'grupamento';
  if (tokens.some(w => w === 'pelotao' || w === 'pel')) return 'pelotao';
  return 'cia';
}

function emptyColumns_() {
  const o = {}; Object.keys(FIELD_ALIASES).forEach(k => o[k] = -1); return o;
}
function containsWords_(tokens, aliasTokens) {
  for (let i = 0; i + aliasTokens.length <= tokens.length; i++) {
    let ok = true;
    for (let j = 0; j < aliasTokens.length; j++) if (tokens[i + j] !== aliasTokens[j]) { ok = false; break; }
    if (ok) return true;
  }
  return false;
}
function findSheet_(ss, names) {
  for (let i = 0; i < names.length; i++) { const s = ss.getSheetByName(names[i]); if (s) return s; }
  const nk = s => key_(s).replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
  const wanted = names.map(nk);
  const all = ss.getSheets();
  for (let i = 0; i < all.length; i++) if (wanted.indexOf(nk(all[i].getName())) >= 0) return all[i];
  return null;
}
function readDictionary_(ss) {
  const sheet = findSheet_(ss, CFG.DICTIONARY_SHEETS);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getDisplayValues();
}

/* ======================================================================= */
/*  Nomes amigáveis e validação                                            */
/* ======================================================================= */

/** Texto da célula; números formatados como data voltam a ser número; booleanos viram vazio. */
function cellStr_(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return '';
  if (v instanceof Date) {
    if (v.getFullYear() <= 1900) return String(Math.round((v.getTime() - Date.UTC(1899, 11, 30)) / 864e5));
    return '';
  }
  return String(v).trim().replace(/\s+/g, ' ');
}
function isJunk_(s) {
  return !s || /^#/.test(s) || /^(sim|nao|não|s|n|x|ok|true|false|verdadeiro|falso|yes|no|-+|—|n\/?a|nd|null|undefined|0)$/i.test(s);
}
/** Código interno/ID (ex.: 2020-017737686-001, 310010) — nunca exibido na interface. */
function isOpaque_(s) {
  s = String(s || '').trim();
  return /^\d{4,}$/.test(s) || /^\d[\d.\-\/]{5,}$/.test(s) || /^[A-Za-z0-9]+(?:[-_/][A-Za-z0-9]+){2,}$/.test(s);
}
/**
 * Nome oficial validado. RPM e Cia só aceitam numeração ("01ª RPM", "03ª Cia PMRv");
 * Pelotão/Grupamento aceitam numeração ou nome próprio; Município aceita nome.
 */
function strictName_(raw, type) {
  const s = cellStr_(raw);
  if (isJunk_(s)) return '';
  if (type === 'cidade') return cityName_(s);
  const x = extractHier_(s, type);
  if (x) return x;
  if (/^\d{1,2}$/.test(s) && Number(s) > 0) return ordinal_(Number(s), type);
  if (type === 'rpm' || type === 'cia') return '';
  if (isOpaque_(s) || hierCount_(s) > 0 || /^\d/.test(s)) return '';
  if (!/[A-Za-zÀ-ú]{3,}/.test(s)) return '';
  const m = s.match(type === 'pelotao' ? /^(?:Pel(?:ot[aã]o)?\.?)\s+(.+)$/i : /^(?:Gp|Grupamento)\s+(.+)$/i);
  const base = (m ? m[1] : s).replace(/^(?:PM\s*RV|PRV|RV)\s+/i, '').trim();
  if (!base) return '';
  return (type === 'pelotao' ? 'Pelotão ' : 'Grupamento ') + (base === base.toUpperCase() ? titleCase_(base) : base);
}
function extractHier_(value, type) {
  const s = cellStr_(value);
  const list = HIER_RX[type] || [];
  for (let i = 0; i < list.length; i++) {
    const m = s.match(list[i]);
    if (m && Number(m[1]) > 0) return ordinal_(Number(m[1]), type);
  }
  return '';
}
function hierCount_(s) { return HIER.filter(t => extractHier_(s, t)).length; }
function ordinal_(n, type) {
  const female = type === 'rpm' || type === 'cia';
  const name = type === 'rpm' ? 'RPM' : type === 'cia' ? 'Cia PMRv' : type === 'pelotao' ? 'Pelotão' : 'Grupamento';
  return (n < 10 ? '0' : '') + n + (female ? 'ª' : 'º') + ' ' + name;
}
/**
 * Município: sem "/MG", sem código, com o NOME OFICIAL do IBGE (853 municípios de MG).
 * Grafias diferentes ("Sao Joao del Rei", "SÃO JOÃO DEL-REI", "Brasópolis") viram o nome oficial;
 * nomes que não são municípios de MG são descartados (e listados em diagnosticarPlanilha).
 */
function cityName_(raw) {
  const s = cellStr_(raw).replace(/\s*[-/(]\s*MG\s*\)?$/i, '').trim();
  if (isJunk_(s) || isOpaque_(s) || /^\d/.test(s) || hierCount_(s) > 0) return '';
  if (!/[A-Za-zÀ-ú]{2,}/.test(s)) return '';
  const local = s === s.toUpperCase() || s === s.toLowerCase() ? titleCase_(s) : s;
  const of = municipioOficial_(s);
  return of === null ? local : of;   // null = lista oficial indisponível: mantém o nome como veio
}

/* ---------- lista oficial de municípios de MG (IBGE) ---------- */
const MUNI_ = { mapa: null, memo: Object.create(null), fundidos: Object.create(null), rejeitados: Object.create(null) };
const MUNI_SHEET = '_MUNICIPIOS_MG';
// nomes antigos ou populares que não se resolvem pela grafia
const MUNI_ALIAS = { itabirinhademantena: 'Itabirinha', saotomedasletras: 'São Thomé das Letras', brasopolis: 'Brazópolis',
  donaeusebia: 'Dona Euzébia', gouvea: 'Gouveia', piui: 'Piumhi' };
function muniKey_(s) { return key_(s).replace(/[^a-z0-9]/g, ''); }
/** Mapa chave → nome oficial. Busca no IBGE uma vez e guarda na aba oculta _MUNICIPIOS_MG. */
function municipiosMG_() {
  if (MUNI_.mapa !== null) return MUNI_.mapa;
  let nomes = cacheGet_('muni_mg');
  if (!nomes) {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(MUNI_SHEET);
    if (sh && sh.getLastRow() > 800) nomes = sh.getRange(2, 2, sh.getLastRow() - 1, 1).getValues().map(r => String(r[0])).filter(Boolean);
    if (!nomes) {
      try {
        const r = UrlFetchApp.fetch('https://servicodados.ibge.gov.br/api/v1/localidades/estados/31/municipios', { muteHttpExceptions: true });
        const lista = r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : [];
        if (lista.length > 800) {
          nomes = lista.map(m => m.nome);
          try {   // guarda na planilha para não depender do IBGE nas próximas vezes
            if (!sh) { sh = ss.insertSheet(MUNI_SHEET); sh.hideSheet(); }
            sh.getRange(1, 1, lista.length + 1, 2).setValues([['codigo_ibge', 'municipio']].concat(lista.map(m => [String(m.id), m.nome])));
          } catch (e) { /* sem permissão de escrita: usa só o cache */ }
        }
      } catch (e) { nomes = null; }
    }
    if (nomes) cacheSet_('muni_mg', nomes, 21600);
  }
  if (!nomes || !nomes.length) { MUNI_.mapa = false; return false; }
  const mapa = Object.create(null);
  nomes.forEach(n => { mapa[muniKey_(n)] = n; });
  MUNI_.mapa = mapa;
  return mapa;
}
function distEd_(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (cur[j] < best) best = cur[j]; }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
/** Nome oficial, '' se não for município de MG, ou null se a lista oficial não estiver disponível. */
function municipioOficial_(s) {
  const mapa = municipiosMG_();
  if (!mapa) return null;
  const k = muniKey_(s);
  if (k in MUNI_.memo) return MUNI_.memo[k];
  let of = mapa[k] || (MUNI_ALIAS[k] && mapa[muniKey_(MUNI_ALIAS[k])]) || '';
  if (!of && k.length >= 5) {   // erro de digitação: a única cidade oficial a 1 (ou 2, nomes longos) letras de distância
    const max = k.length >= 9 ? 2 : 1;
    let best = '', bd = max + 1, empate = false;
    Object.keys(mapa).forEach(m => { const d = distEd_(k, m, max); if (d < bd) { bd = d; best = mapa[m]; empate = false; } else if (d === bd && d <= max) empate = true; });
    if (best && bd <= max && !empate) of = best;
  }
  if (of && muniKey_(of) !== k) MUNI_.fundidos[cellStr_(s)] = of;
  if (!of) MUNI_.rejeitados[cellStr_(s)] = 1;
  MUNI_.memo[k] = of;
  return of;
}
/** "2º Pel PMRv - Sete Lagoas" → "Sete Lagoas". */
function sedeFromText_(raw) {
  const parts = cellStr_(raw).split(/\s+[-–—]\s+/);
  if (parts.length < 2) return '';
  return cityName_(parts[parts.length - 1]);
}
function codeKey_(v) {
  const s = cellStr_(v).toUpperCase();
  if (isJunk_(s)) return '';
  return s.replace(/\s+/g, '').replace(/^0+(?=\d)/, '');
}
function typeKey_(s) {
  const v = key_(s).replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(rpm|regiao|regiao policial)$/.test(v)) return 'rpm';
  if (/^(cia|companhia|cia pmrv|companhia pmrv)$/.test(v)) return 'cia';
  if (/^(pel|pelotao|pel pmrv|pelotao pmrv)$/.test(v)) return 'pelotao';
  if (/^(gp|grupamento|gp pmrv|grupamento pmrv)$/.test(v)) return 'grupamento';
  if (/^(cidade|municipio|municipio cidade)$/.test(v)) return 'cidade';
  return '';
}
function titleCase_(s) {
  const small = ['de', 'da', 'do', 'das', 'dos', 'e'];
  return s.toLowerCase().split(' ').map((w, i) =>
    i > 0 && small.indexOf(w) >= 0 ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}
function selectedKey_(value) {
  const s = String(value || '').trim();
  return !s || s.toUpperCase() === 'TODOS' ? '' : key_(s);
}
function key_(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
function sortPt_(a, b) { return a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' }); }

/* ======================================================================= */
/*  Números, coordenadas, datas, horas, mapas                              */
/* ======================================================================= */

function number_(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let s = String(value).trim().replace(/\s/g, '');
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.'); else s = s.replace(',', '.');
  const n = Number(s); return Number.isFinite(n) ? n : null;
}
/** Aceita "-19,9167", "-19.9167" e valores sem separador decimal (ex.: -199167000). */
function coord_(value, limit) {
  let n = number_(value);
  if (n === null) return null;
  let guard = 0;
  while (Math.abs(n) > limit && guard++ < 12) n /= 10;
  return Math.abs(n) <= limit ? n : null;
}
function splitCoord_(value) {
  const m = String(value || '').match(/(-?\d+(?:[.,]\d+)?)\s*[;,\s]\s*(-?\d+(?:[.,]\d+)?)/);
  if (!m) return [null, null];
  return [coord_(m[1], 90), coord_(m[2], 180)];
}
function finite_(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value); return Number.isFinite(n) ? n : null;
}
/** Janela horária com fim exclusivo; atravessa a meia-noite (ex.: 19h → 01h). */
function inWindow_(h, from, to) {
  if (from === to) return h === from;
  return from < to ? h >= from && h < to : h >= from || h < to;
}
function getHour_(value, tz) {
  if (value instanceof Date) {
    if (value.getFullYear() > 1900 && value.getHours() === 0 && value.getMinutes() === 0 && value.getSeconds() === 0) return null; // só data
    return Number(Utilities.formatDate(value, tz, 'H'));
  }
  if (typeof value === 'number') {
    if (value >= 0 && value < 1) return Math.floor(value * 24);           // fração do dia
    if (Number.isInteger(value) && value >= 0 && value <= 2359 && value % 100 < 60) return value > 23 ? Math.floor(value / 100) : value;
    return null;
  }
  const s = String(value || '').trim();
  const m = s.match(/(\d{1,2})[:h]\d{2}/i) || s.match(/^(\d{1,2})h?$/i);
  if (!m) return null;
  const h = Number(m[1]);
  return h >= 0 && h <= 23 ? h : null;
}
/** Data em milissegundos (Date, "dd/mm/aaaa", "aaaa-mm-dd"). */
function parseDate_(v) {
  if (v instanceof Date) return v.getFullYear() > 1900 ? v.getTime() : null;
  if (typeof v === 'number' && v > 20000 && v < 80000) return Date.UTC(1899, 11, 30) + v * 864e5; // serial
  const s = String(v || '').trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) { const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]); return new Date(y, Number(m[2]) - 1, Number(m[1])).getTime(); }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return null;
}
function geocode_(name) {
  const k = 'geo_' + digest_(key_(name));
  const hit = cacheGet_(k);
  if (hit) return hit;
  try {
    const res = Maps.newGeocoder().setRegion('br').setLanguage('pt-BR').geocode(name + ', ' + CFG.UF + ', Brasil');
    if (res.status !== 'OK' || !res.results.length) return { nome: name };
    const loc = res.results[0].geometry.location;
    const out = { nome: name, lat: loc.lat, lng: loc.lng };
    cacheSet_(k, out, 21600);
    return out;
  } catch (e) { return { nome: name }; }
}
function wazeType_(type, sub) {
  const t = { ACCIDENT: 'Acidente', JAM: 'Congestionamento', WEATHERHAZARD: 'Perigo', HAZARD: 'Perigo',
    ROAD_CLOSED: 'Via interditada', POLICE: 'Polícia', MISC: 'Alerta' }[type] || 'Alerta';
  return sub ? t + ' (' + String(sub).toLowerCase().replace(/_/g, ' ') + ')' : t;
}
function pairs_(flat) { const o = []; for (let i = 0; i + 1 < flat.length; i += 2) o.push([round_(flat[i], 5), round_(flat[i + 1], 5)]); return o; }
function stripHtml_(s) { return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(); }
function digest_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s)).replace(/=+$/, '');
}
function round_(n, d) { const f = Math.pow(10, d); return Math.round(n * f) / f; }

/* ======================================================================= */
/*  Cache (divide em blocos para respeitar o limite de 100 KB por chave)   */
/* ======================================================================= */

function cacheSet_(name, obj, seconds) {
  try {
    const c = CacheService.getScriptCache();
    const json = JSON.stringify(obj), size = 90000, parts = Math.ceil(json.length / size);
    if (parts > 20) return;
    const data = {};
    for (let i = 0; i < parts; i++) data[CFG.CACHE_PREFIX + name + '_' + i] = json.substr(i * size, size);
    data[CFG.CACHE_PREFIX + name] = String(parts);
    c.putAll(data, seconds || CFG.CACHE_SECONDS);
  } catch (e) { /* cache é só otimização */ }
}
function cacheGet_(name) {
  try {
    const c = CacheService.getScriptCache();
    const parts = Number(c.get(CFG.CACHE_PREFIX + name));
    if (!parts) return null;
    const keys = []; for (let i = 0; i < parts; i++) keys.push(CFG.CACHE_PREFIX + name + '_' + i);
    const got = c.getAll(keys);
    let json = '';
    for (let i = 0; i < keys.length; i++) { if (got[keys[i]] == null) return null; json += got[keys[i]]; }
    return JSON.parse(json);
  } catch (e) { return null; }
}

/* ======================================================================= */
/*  Gestão: gestores autorizados pelo administrador e rotas definidas por  */
/*  eles. A rota do gestor vigente no dia prevalece sobre a do sistema.    */
/* ======================================================================= */

const GESTAO = {
  GESTORES: '_GESTORES',          // aba oculta: usuário, nome, hash da senha, escopo
  PLANOS: '_PLANOS_GESTOR',       // aba oculta: um plano (rota) por linha
  SESSAO_S: 21600,                // sessão de 6 h
  TENTATIVAS: 5,                  // tentativas de senha antes do bloqueio de 15 min
  MAX_PONTOS: 25,
  COLS_GESTORES: ['usuario', 'nome', 'salt', 'hash', 'cia', 'pelotao', 'grupamento', 'ativo', 'trocar_senha', 'criado_em', 'ultimo_acesso'],
  COLS_PLANOS: ['id', 'titulo', 'cia', 'pelotao', 'grupamento', 'cidade', 'data_ini', 'data_fim', 'repeticao', 'dias_semana',
                'pontos_json', 'orientacoes', 'autor', 'autor_nome', 'criado_em', 'atualizado_em', 'ativo']
};

/** Menu da planilha: só quem edita a planilha (o administrador) consegue usá-lo. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Rota Preventiva')
    .addItem('Definir senha do administrador', 'definirSenhaAdmin')
    .addItem('Arquivar execuções antigas agora', 'arquivarExecucoesMenu_')
    .addToUi();
}

/** Define (ou troca) a senha do administrador. Usuário de acesso na aba Gestão: admin. */
function definirSenhaAdmin() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('Senha do administrador', 'Digite a nova senha do administrador (mínimo 8 caracteres). ' +
    'Na aba Gestão do aplicativo, entre com o usuário "admin" e esta senha.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const senha = r.getResponseText();
  if (!senha || senha.length < 8) { ui.alert('A senha precisa ter pelo menos 8 caracteres. Nada foi alterado.'); return; }
  const salt = Utilities.getUuid();
  PropertiesService.getScriptProperties().setProperties({ ADMIN_SALT: salt, ADMIN_HASH: hashSenha_(salt, senha) });
  ui.alert('Senha do administrador definida. Usuário: admin');
}

function arquivarExecucoesMenu_() { SpreadsheetApp.getUi().alert(arquivarExecucoes()); }

function hashSenha_(salt, senha) {
  let h = salt + '|' + senha;
  for (let i = 0; i < 200; i++) {
    h = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8)
      .map(b => ('0' + (b & 255).toString(16)).slice(-2)).join('');
  }
  return h;
}
function iguais_(a, b) {   // comparação em tempo constante
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

function gestaoSheet_(nome, cols) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(nome);
  if (!sh) {
    sh = ss.insertSheet(nome);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');   // tudo como texto (datas ISO)
    sh.setFrozenRows(1);
    sh.hideSheet();
  }
  return sh;
}
function gestaoLer_(nome, cols) {
  const sh = gestaoSheet_(nome, cols), n = sh.getLastRow();
  if (n < 2) return [];
  const tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  return sh.getRange(2, 1, n - 1, cols.length).getValues().map((r, i) => {
    const o = { _linha: i + 2 };
    cols.forEach((c, j) => { const v = r[j]; o[c] = v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v == null ? '' : v); });
    return o;
  }).filter(o => o[cols[0]]);
}
function gestaoGravar_(nome, cols, obj) {
  const sh = gestaoSheet_(nome, cols), row = cols.map(c => obj[c] == null ? '' : String(obj[c]));
  if (obj._linha) sh.getRange(obj._linha, 1, 1, cols.length).setNumberFormat('@').setValues([row]);
  else { const r = sh.getLastRow() + 1; sh.getRange(r, 1, 1, cols.length).setNumberFormat('@').setValues([row]); }
}
function gestaoLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function agora_() { return Utilities.formatDate(new Date(), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm'); }
function hoje_() { return Utilities.formatDate(new Date(), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd'); }
function limpa_(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, max || 120); }

/* ---------- sessão ---------- */
function gestaoLogin(req) {
  req = req || {};
  const usuario = key_(req.usuario).replace(/\s/g, ''), senha = String(req.senha || '');
  if (!usuario || !senha) return { ok: false, motivo: 'Informe usuário e senha.' };
  const cache = CacheService.getScriptCache(), kf = 'gf_' + digest_(usuario);
  const falhas = Number(cache.get(kf) || 0);
  if (falhas >= GESTAO.TENTATIVAS) return { ok: false, motivo: 'Muitas tentativas. Aguarde 15 minutos e tente de novo.' };
  const falhou = () => { cache.put(kf, String(falhas + 1), 900); return { ok: false, motivo: 'Usuário ou senha incorretos.' }; };
  let sess = null;
  if (usuario === 'admin') {
    const p = PropertiesService.getScriptProperties();
    // Alternativa ao menu: propriedade ADMIN_SENHA (Configurações do projeto ▸ Propriedades do script).
    // No primeiro login ela é convertida em hash e apagada.
    const plana = p.getProperty('ADMIN_SENHA');
    if (plana) {
      const s0 = Utilities.getUuid();
      p.setProperties({ ADMIN_SALT: s0, ADMIN_HASH: hashSenha_(s0, plana) });
      p.deleteProperty('ADMIN_SENHA');
    }
    const salt = p.getProperty('ADMIN_SALT'), hash = p.getProperty('ADMIN_HASH');
    if (!salt || !hash) return { ok: false, motivo: 'O administrador ainda não definiu a senha. Na planilha: menu Rota Preventiva ▸ Definir senha do administrador (ou a propriedade ADMIN_SENHA no editor do Apps Script).' };
    if (!iguais_(hashSenha_(salt, senha), hash)) return falhou();
    sess = { usuario: 'admin', nome: 'Administrador', papel: 'admin', escopo: { cia: '', pelotao: '', grupamento: '' }, trocar: false };
  } else {
    const g = gestaoLer_(GESTAO.GESTORES, GESTAO.COLS_GESTORES).find(x => x.usuario === usuario);
    if (!g || g.ativo !== 'sim' || !iguais_(hashSenha_(g.salt, senha), g.hash)) return falhou();
    sess = { usuario: g.usuario, nome: g.nome, papel: 'gestor', escopo: { cia: g.cia, pelotao: g.pelotao, grupamento: g.grupamento }, trocar: g.trocar_senha === 'sim' };
    gestaoLock_(() => { g.ultimo_acesso = agora_(); gestaoGravar_(GESTAO.GESTORES, GESTAO.COLS_GESTORES, g); });
  }
  cache.remove(kf);
  const token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  cache.put('gs_' + token, JSON.stringify(sess), GESTAO.SESSAO_S);
  return { ok: true, token: token, usuario: sess.usuario, nome: sess.nome, papel: sess.papel, escopo: sess.escopo, trocarSenha: sess.trocar };
}
/** Situação do acesso (sem dados sensíveis): a senha do administrador já foi definida? */
function gestaoStatus() {
  const p = PropertiesService.getScriptProperties();
  return { adminDefinido: !!(p.getProperty('ADMIN_HASH') || p.getProperty('ADMIN_SENHA')) };
}
function gestaoSair(token) { if (token) CacheService.getScriptCache().remove('gs_' + token); return { ok: true }; }

/** Valida o token; para gestor, confere na aba se continua ativo (o administrador pode desativar a qualquer momento). */
function sessao_(token, soAdmin) {
  const raw = token && CacheService.getScriptCache().get('gs_' + token);
  if (!raw) throw new Error('Sessão expirada. Entre novamente.');
  const s = JSON.parse(raw);
  if (s.papel !== 'admin') {
    const g = gestaoLer_(GESTAO.GESTORES, GESTAO.COLS_GESTORES).find(x => x.usuario === s.usuario);
    if (!g || g.ativo !== 'sim') { CacheService.getScriptCache().remove('gs_' + token); throw new Error('Acesso de gestor desativado pelo administrador.'); }
    s.escopo = { cia: g.cia, pelotao: g.pelotao, grupamento: g.grupamento }; s.nome = g.nome; s.gestor = g;
  }
  if (soAdmin && s.papel !== 'admin') throw new Error('Somente o administrador pode fazer isso.');
  return s;
}
function gestaoSessao(token) {
  try { const s = sessao_(token); return { ok: true, usuario: s.usuario, nome: s.nome, papel: s.papel, escopo: s.escopo, trocarSenha: !!(s.gestor && s.gestor.trocar_senha === 'sim') }; }
  catch (e) { return { ok: false, motivo: e.message }; }
}
function gestaoTrocarSenha(req) {
  req = req || {};
  const s = sessao_(req.token), nova = String(req.nova || '');
  if (nova.length < 6) return { ok: false, motivo: 'A nova senha precisa ter pelo menos 6 caracteres.' };
  if (s.papel === 'admin') return { ok: false, motivo: 'A senha do administrador é trocada na planilha: menu Rota Preventiva ▸ Definir senha do administrador.' };
  const g = s.gestor;
  if (!iguais_(hashSenha_(g.salt, String(req.atual || '')), g.hash)) return { ok: false, motivo: 'Senha atual incorreta.' };
  return gestaoLock_(() => { g.salt = Utilities.getUuid(); g.hash = hashSenha_(g.salt, nova); g.trocar_senha = 'nao'; gestaoGravar_(GESTAO.GESTORES, GESTAO.COLS_GESTORES, g); return { ok: true }; });
}

/* ---------- gestores (somente administrador) ---------- */
function gestaoListarGestores(token) {
  sessao_(token, true);
  return gestaoLer_(GESTAO.GESTORES, GESTAO.COLS_GESTORES).map(g => ({ usuario: g.usuario, nome: g.nome, cia: g.cia, pelotao: g.pelotao,
    grupamento: g.grupamento, ativo: g.ativo === 'sim', trocarSenha: g.trocar_senha === 'sim', criadoEm: g.criado_em, ultimoAcesso: g.ultimo_acesso }));
}
function gestaoSalvarGestor(req) {
  req = req || {};
  sessao_(req.token, true);
  const d = req.gestor || {}, usuario = key_(d.usuario).replace(/[^a-z0-9._-]/g, '');
  if (!usuario || usuario.length < 3) return { ok: false, motivo: 'Usuário inválido: use ao menos 3 letras ou números, sem espaços.' };
  if (usuario === 'admin') return { ok: false, motivo: 'O usuário "admin" é reservado ao administrador.' };
  const nome = limpa_(d.nome, 80);
  if (!nome) return { ok: false, motivo: 'Informe o nome do gestor.' };
  return gestaoLock_(() => {
    const todos = gestaoLer_(GESTAO.GESTORES, GESTAO.COLS_GESTORES);
    let g = todos.find(x => x.usuario === usuario);
    if (d.novo && g) return { ok: false, motivo: 'Já existe um gestor com o usuário "' + usuario + '".' };
    if (!g) {
      if (!d.senha || String(d.senha).length < 6) return { ok: false, motivo: 'Defina uma senha provisória com pelo menos 6 caracteres.' };
      g = { usuario: usuario, criado_em: agora_(), ultimo_acesso: '' };
    }
    Object.assign(g, { nome: nome, cia: limpa_(d.cia), pelotao: limpa_(d.pelotao), grupamento: limpa_(d.grupamento), ativo: d.ativo === false ? 'nao' : 'sim' });
    if (d.senha) {
      if (String(d.senha).length < 6) return { ok: false, motivo: 'A senha precisa ter pelo menos 6 caracteres.' };
      g.salt = Utilities.getUuid(); g.hash = hashSenha_(g.salt, String(d.senha)); g.trocar_senha = 'sim';
    }
    gestaoGravar_(GESTAO.GESTORES, GESTAO.COLS_GESTORES, g);
    return { ok: true };
  });
}
function gestaoExcluirGestor(req) {
  req = req || {};
  sessao_(req.token, true);
  return gestaoLock_(() => {
    const g = gestaoLer_(GESTAO.GESTORES, GESTAO.COLS_GESTORES).find(x => x.usuario === req.usuario);
    if (!g) return { ok: false, motivo: 'Gestor não encontrado.' };
    gestaoSheet_(GESTAO.GESTORES, GESTAO.COLS_GESTORES).deleteRow(g._linha);
    return { ok: true };
  });
}

/* ---------- planos (rotas do gestor) ---------- */
const NIVEIS_ESCOPO_ = ['cia', 'pelotao', 'grupamento'];
/** O escopo "de dentro" está contido no "de fora"? (campo vazio = todos). */
function dentro_(fora, dentro) { return NIVEIS_ESCOPO_.every(k => !fora[k] || key_(fora[k]) === key_(dentro[k])); }

function isoOk_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
function isoDate_(s) { const p = String(s).split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); }
function isoStr_(d) { return d.toISOString().slice(0, 10); }
function addMeses_(ini, m) {   // mesmo dia do mês seguinte (ou do último dia, se não existir) menos 1 dia
  const d = isoDate_(ini), dia = d.getUTCDate();
  const alvo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, 1));
  const ult = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(dia > ult ? ult : dia - 1);   // dia 0 = último dia do mês anterior
  return isoStr_(alvo);
}
function dataFim_(rep, ini, fim) {
  if (rep === 'semana') { const d = isoDate_(ini); d.setUTCDate(d.getUTCDate() + 6); return isoStr_(d); }
  if (rep === 'mes') return addMeses_(ini, 1);
  if (rep === 'ano') return addMeses_(ini, 12);
  if (rep === 'periodo') return fim;
  return ini;
}
function horaOk_(h) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(h || '')); }

function planoPublico_(p) {
  let pontos = [];
  try { pontos = JSON.parse(p.pontos_json || '[]'); } catch (e) { pontos = []; }
  return { id: p.id, titulo: p.titulo, cia: p.cia, pelotao: p.pelotao, grupamento: p.grupamento, cidade: p.cidade,
    dataIni: p.data_ini, dataFim: p.data_fim, repeticao: p.repeticao, diasSemana: p.dias_semana || '0123456',
    pontos: pontos, orientacoes: p.orientacoes, autor: p.autor, autorNome: p.autor_nome,
    criadoEm: p.criado_em, atualizadoEm: p.atualizado_em, ativo: p.ativo !== 'nao' };
}
function vigenteEm_(p, dia) {
  if (p.ativo === 'nao' || !isoOk_(p.data_ini) || !isoOk_(p.data_fim)) return false;
  if (dia < p.data_ini || dia > p.data_fim) return false;
  const dow = String(isoDate_(dia).getUTCDay());
  return (p.dias_semana || '0123456').indexOf(dow) >= 0;
}

function gestaoListarPlanos(token) {
  const s = sessao_(token);
  return { hoje: hoje_(), planos: gestaoLer_(GESTAO.PLANOS, GESTAO.COLS_PLANOS).filter(p => dentro_(s.escopo, p)).map(planoPublico_) };
}

function gestaoSalvarPlano(req) {
  req = req || {};
  const s = sessao_(req.token), d = req.plano || {};
  const esc = { cia: limpa_(d.cia), pelotao: limpa_(d.pelotao), grupamento: limpa_(d.grupamento), cidade: limpa_(d.cidade) };
  if (!dentro_(s.escopo, esc)) return { ok: false, motivo: 'Este plano está fora da sua área (' + escopoTxt_(s.escopo) + '). Ajuste os filtros de fração.' };
  if (!isoOk_(d.dataIni)) return { ok: false, motivo: 'Informe a data inicial.' };
  const rep = ['dia', 'semana', 'mes', 'ano', 'periodo'].indexOf(d.repeticao) >= 0 ? d.repeticao : 'dia';
  if (rep === 'periodo' && (!isoOk_(d.dataFim) || d.dataFim < d.dataIni)) return { ok: false, motivo: 'A data final precisa ser igual ou posterior à inicial.' };
  const fim = dataFim_(rep, d.dataIni, d.dataFim);
  if (fim > addMeses_(d.dataIni, 24)) return { ok: false, motivo: 'O período máximo de um plano é de 2 anos.' };
  const dias = rep === 'dia' ? '0123456' : String(d.diasSemana || '0123456').replace(/[^0-6]/g, '');
  if (!dias) return { ok: false, motivo: 'Marque pelo menos um dia da semana.' };
  const pontos = (d.pontos || []).slice(0, GESTAO.MAX_PONTOS).map(p => ({
    lat: round_(Number(p.lat), 6), lng: round_(Number(p.lng), 6), nome: limpa_(p.nome, 80), tipo: p.tipo === 'passagem' ? 'passagem' : 'base',
    operacao: limpa_(p.operacao, 160), hIni: horaOk_(p.hIni) ? p.hIni : '', hFim: horaOk_(p.hFim) ? p.hFim : '', cidade: limpa_(p.cidade, 60)
  })).filter(p => isFinite(p.lat) && isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180);
  if (!pontos.length) return { ok: false, motivo: 'Inclua pelo menos um ponto na rota.' };
  const semOp = pontos.filter(p => p.tipo === 'base' && !p.operacao).length;
  return gestaoLock_(() => {
    const todos = gestaoLer_(GESTAO.PLANOS, GESTAO.COLS_PLANOS);
    let p = d.id ? todos.find(x => x.id === d.id) : null;
    if (d.id && !p) return { ok: false, motivo: 'Plano não encontrado (pode ter sido excluído).' };
    if (p && !dentro_(s.escopo, p)) return { ok: false, motivo: 'Você não pode alterar planos de outra área.' };
    if (!p) p = { id: Utilities.getUuid().slice(0, 8), criado_em: agora_() };
    Object.assign(p, esc, {
      titulo: limpa_(d.titulo, 100) || 'Rota do gestor', data_ini: d.dataIni, data_fim: fim, repeticao: rep, dias_semana: dias,
      pontos_json: JSON.stringify(pontos), orientacoes: limpa_(d.orientacoes, 1000), autor: s.usuario, autor_nome: s.nome,
      atualizado_em: agora_(), ativo: d.ativo === false ? 'nao' : 'sim'
    });
    gestaoGravar_(GESTAO.PLANOS, GESTAO.COLS_PLANOS, p);
    // planos da mesma fração que coincidem em algum dia: prevalece o mais específico e, empatando, o mais recente
    const conflitos = todos.filter(o => o.id !== p.id && o.ativo !== 'nao' && NIVEIS_ESCOPO_.concat(['cidade']).every(k => key_(o[k]) === key_(p[k])) &&
      o.data_ini <= p.data_fim && o.data_fim >= p.data_ini).map(o => o.titulo + ' (' + o.data_ini + ' a ' + o.data_fim + ')');
    return { ok: true, id: p.id, dataFim: fim, conflitos: conflitos, semOperacao: semOp };
  });
}
function gestaoExcluirPlano(req) {
  req = req || {};
  const s = sessao_(req.token);
  return gestaoLock_(() => {
    const p = gestaoLer_(GESTAO.PLANOS, GESTAO.COLS_PLANOS).find(x => x.id === req.id);
    if (!p) return { ok: false, motivo: 'Plano não encontrado.' };
    if (!dentro_(s.escopo, p)) return { ok: false, motivo: 'Você não pode excluir planos de outra área.' };
    gestaoSheet_(GESTAO.PLANOS, GESTAO.COLS_PLANOS).deleteRow(p._linha);
    return { ok: true };
  });
}
function gestaoAtivarPlano(req) {
  req = req || {};
  const s = sessao_(req.token);
  return gestaoLock_(() => {
    const p = gestaoLer_(GESTAO.PLANOS, GESTAO.COLS_PLANOS).find(x => x.id === req.id);
    if (!p || !dentro_(s.escopo, p)) return { ok: false, motivo: 'Plano não encontrado.' };
    p.ativo = req.ativo ? 'sim' : 'nao'; p.atualizado_em = agora_();
    gestaoGravar_(GESTAO.PLANOS, GESTAO.COLS_PLANOS, p);
    return { ok: true };
  });
}
/** Busca de endereço para incluir um ponto (somente gestores). */
function gestaoBuscarEndereco(req) {
  req = req || {};
  sessao_(req.token);
  const txt = limpa_(req.texto, 150);
  if (!txt) return { ok: false, motivo: 'Digite um endereço, local ou rodovia e km.' };
  try {
    const res = Maps.newGeocoder().setRegion('br').setLanguage('pt-BR').geocode(txt + ', ' + CFG.UF + ', Brasil');
    if (res.status !== 'OK' || !res.results.length) return { ok: false, motivo: 'Endereço não encontrado.' };
    return { ok: true, resultados: res.results.slice(0, 5).map(r => ({ nome: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng })) };
  } catch (e) { return { ok: false, motivo: String(e && e.message || e) }; }
}
function escopoTxt_(e) { return [e.cia, e.pelotao, e.grupamento].filter(Boolean).join(' · ') || 'todo o CPE'; }

/**
 * Rota do gestor para a fração e o dia (padrão: hoje). Vale o plano cuja fração contém a seleção do usuário;
 * havendo mais de um, o mais específico e, empatando, o atualizado por último.
 * sel: {cia, pelotao, grupamento, cidade} (nomes da interface; vazio = todos).
 */
function planoDoDia(req) {
  req = req || {};
  const dia = isoOk_(req.data) ? req.data : hoje_();
  const sel = { cia: req.cia || '', pelotao: req.pelotao || '', grupamento: req.grupamento || '', cidade: req.cidade || '' };
  const cands = gestaoLer_(GESTAO.PLANOS, GESTAO.COLS_PLANOS).filter(p => vigenteEm_(p, dia) &&
    NIVEIS_ESCOPO_.concat(['cidade']).every(k => !p[k] || key_(p[k]) === key_(sel[k])));
  const esp = p => NIVEIS_ESCOPO_.concat(['cidade']).filter(k => p[k]).length;
  cands.sort((a, b) => (esp(b) - esp(a)) || (b.atualizado_em > a.atualizado_em ? 1 : b.atualizado_em < a.atualizado_em ? -1 : 0));
  return { data: dia, hoje: hoje_(), plano: cands.length ? planoPublico_(cands[0]) : null, outros: Math.max(0, cands.length - 1) };
}

/* ======================================================================= */
/*  Execução da rota: cumprimento pelo efetivo, acompanhamento ao vivo e   */
/*  auditoria. Armazenamento enxuto: uma linha por patrulhamento; posição  */
/*  ao vivo só no cache; linhas antigas arquivadas por ano.                */
/* ======================================================================= */
const EXEC = {
  SHEET: '_EXECUCOES',
  COLS: ['id', 'data', 'inicio', 'fim', 'status', 'viatura', 'responsavel', 'cia', 'pelotao', 'grupamento', 'cidade', 'fonte', 'plano_id',
         'titulo', 'n_pontos', 'cumpridos', 'parciais', 'atraso_med_min', 'km', 'paradas', 'trilha', 'atualizado'],
  RETENCAO_MESES: 3,    // meses mantidos nesta planilha; o restante vai para o arquivo anual
  LIVE_S: 21600,        // posição ao vivo no cache (renovada a cada envio)
  MAX_PARADAS: 25,
  MAX_TRILHA: 4000,     // caracteres da trilha (polilinha codificada; ~1 ponto a cada 3 min)
  TOL_CHEGADA_M: 500,   // o servidor só aceita chegada com GPS a até esta distância do ponto
  TOL_PRECISAO_M: 300   // e com precisão do GPS melhor que isto
};

/**
 * Validação no servidor (não depende do aparelho): chegada só vale com a posição GPS do momento da chegada
 * perto do ponto e com boa precisão. Caso contrário o ponto fica "nc" (não comprovado) e não conta como cumprido.
 */
function validaParada_(ref, x) {
  if (!ref || ['ok', 'parcial', 'no'].indexOf(x.st) < 0) return x;
  const gp = x.gp;
  const dist = gp ? Math.round(distM_([gp[0], gp[1]], [ref.la, ref.lo])) : null;
  if (dist === null || dist > EXEC.TOL_CHEGADA_M || gp[2] > EXEC.TOL_PRECISAO_M) {
    x.st = 'nc';
    x.inv = dist === null ? 'sem posição GPS na chegada' : dist > EXEC.TOL_CHEGADA_M ? 'GPS a ' + dist + ' m do ponto' : 'GPS impreciso (±' + gp[2] + ' m)';
  } else { x.d = dist; delete x.inv; }
  return x;
}

function execSheet_() { return gestaoSheet_(EXEC.SHEET, EXEC.COLS); }
function execAppend_(sh, obj) {
  const r = sh.getLastRow() + 1;
  if (r > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 500);
  sh.getRange(r, 1, 1, EXEC.COLS.length).setNumberFormat('@').setValues([EXEC.COLS.map(c => obj[c] == null ? '' : String(obj[c]))]);
}
function execRow_(sh, id) {
  const n = sh.getLastRow(); if (n < 2) return 0;
  const f = sh.getRange(2, 1, n - 1, 1).createTextFinder(id).matchEntireCell(true).findNext();
  return f ? f.getRow() : 0;
}
function execObj_(vals) { const o = {}; EXEC.COLS.forEach((c, j) => { const v = vals[j]; o[c] = v instanceof Date ? Utilities.formatDate(v, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd') : String(v == null ? '' : v); }); return o; }
function horaAgora_() { return Utilities.formatDate(new Date(), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'HH:mm'); }
function execId_(s) { return String(s || '').replace(/[^a-f0-9]/g, '').slice(0, 12); }

/** Índice das execuções em andamento (um só registro no cache: [id, hora de início]). */
function liveIndex_(id, add) {
  const cache = CacheService.getScriptCache();
  gestaoLock_(() => {
    let list = []; try { list = JSON.parse(cache.get('live_idx') || '[]'); } catch (e) { list = []; }
    const now = Date.now();
    list = list.filter(x => x[0] !== id && now - x[1] < 16 * 3600e3);
    if (add) list.push([id, now]);
    cache.put('live_idx', JSON.stringify(list), EXEC.LIVE_S);
  });
}

/**
 * Início do patrulhamento (efetivo, sem login). d = { viatura, responsavel, cia, pelotao, grupamento, cidade,
 * fonte: 'gestor'|'sistema', planoId, titulo, paradas: [{n, la, lo, tp: b|p|o, hi, hf, pm, pc}] }.
 */
function execIniciar(d) {
  d = d || {};
  const viatura = limpa_(d.viatura, 30), resp = limpa_(d.responsavel, 60);
  if (!viatura || !resp) return { ok: false, motivo: 'Informe a viatura e o responsável.' };
  const paradas = (d.paradas || []).slice(0, EXEC.MAX_PARADAS).map(p => ({
    n: limpa_(p.n, 80), la: round_(Number(p.la), 5), lo: round_(Number(p.lo), 5), tp: ['b', 'p', 'o'].indexOf(p.tp) >= 0 ? p.tp : 'p',
    hi: horaOk_(p.hi) ? p.hi : '', hf: horaOk_(p.hf) ? p.hf : '', pm: Math.max(0, Math.min(720, Math.round(Number(p.pm) || 0))),
    pc: horaOk_(p.pc) ? p.pc : '', st: 'pend', c: '', s: '', d: 0, m: ''
  })).filter(p => isFinite(p.la) && isFinite(p.lo) && Math.abs(p.la) <= 90 && Math.abs(p.lo) <= 180);
  if (!paradas.length) return { ok: false, motivo: 'Rota sem pontos.' };
  const id = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  const row = { id: id, data: hoje_(), inicio: horaAgora_(), fim: '', status: 'em andamento', viatura: viatura, responsavel: resp,
    cia: limpa_(d.cia), pelotao: limpa_(d.pelotao), grupamento: limpa_(d.grupamento), cidade: limpa_(d.cidade),
    fonte: d.fonte === 'gestor' ? 'gestor' : 'sistema', plano_id: limpa_(d.planoId, 20), titulo: limpa_(d.titulo, 100),
    n_pontos: paradas.length, cumpridos: 0, parciais: 0, atraso_med_min: '', km: 0, paradas: JSON.stringify(paradas), trilha: '', atualizado: agora_() };
  gestaoLock_(() => execAppend_(execSheet_(), row));
  const now = Date.now();
  const live = { id: id, v: viatura, r: resp, cia: row.cia, pelotao: row.pelotao, grupamento: row.grupamento, cidade: row.cidade, fonte: row.fonte,
    titulo: row.titulo, data: row.data, inicio: row.inicio, t0: now, t: now, idxT: now, pos: null, atraso: null, km: 0, paradas: paradas,
    // contexto para o monitor da rota dinâmica: pontos previstos da área (risco base, sensibilidade à chuva, região) e centros das regiões
    cand: (d.cand || []).slice(0, 40).map(c => ({ n: limpa_(c.n, 80), la: round_(Number(c.la), 5), lo: round_(Number(c.lo), 5), b: Math.max(0, Number(c.b) || 0),
      rr: Math.max(0.5, Math.min(4, Number(c.rr) || 1)), r: Math.max(0, Math.min(9, Math.round(Number(c.r) || 0))) })).filter(c => isFinite(c.la) && isFinite(c.lo)),
    regs: (d.regs || []).slice(0, 8).map(p => [round_(Number(p[0]), 3), round_(Number(p[1]), 3)]).filter(p => isFinite(p[0]) && isFinite(p[1])) };
  CacheService.getScriptCache().put('live_' + id, JSON.stringify(live), EXEC.LIVE_S);
  liveIndex_(id, true);
  instalarArquivamento_();
  instalarMonitor_();
  return { ok: true, id: id, data: row.data, inicio: row.inicio };
}

/**
 * Envio periódico do efetivo (a cada ~3 min e a cada chegada/saída de ponto).
 * d = { id, pos: [lat, lng, precisão], paradas: [{st, c, s, d, m}], atraso, km, trilha, fim }.
 * A planilha só é escrita quando o cumprimento de algum ponto muda ou no encerramento.
 */
function execAtualizar(d) {
  d = d || {};
  const id = execId_(d.id); if (!id) return { ok: false, motivo: 'Execução inválida.' };
  const cache = CacheService.getScriptCache(), now = Date.now();
  const st = (d.paradas || []).slice(0, EXEC.MAX_PARADAS).map(p => {
    const x = { st: ['ok', 'parcial', 'pend', 'nao', 'no', 'nc'].indexOf(p.st) >= 0 ? p.st : 'pend', c: horaOk_(p.c) ? p.c : '', s: horaOk_(p.s) ? p.s : '',
      d: Math.max(0, Math.min(99999, Math.round(Number(p.d) || 0))), m: ['g', 'b', 'j'].indexOf(p.m) >= 0 ? p.m : '',
      pr: Math.max(0, Math.min(1440, Math.round(Number(p.pr) || 0))) };   // pr = permanência comprovada pelo GPS (min)
    if (Array.isArray(p.gp) && isFinite(Number(p.gp[0])) && isFinite(Number(p.gp[1]))) x.gp = [round_(Number(p.gp[0]), 5), round_(Number(p.gp[1]), 5), Math.round(Number(p.gp[2]) || 9999)];
    if (p.j) x.j = limpa_(p.j, 200);   // justificativa de chegada sem GPS
    return x;
  });
  const atraso = d.atraso === null || d.atraso === undefined || !isFinite(Number(d.atraso)) ? null : Math.round(Number(d.atraso));
  const km = round_(Math.max(0, Math.min(2000, Number(d.km) || 0)), 1);
  let live = null; try { live = JSON.parse(cache.get('live_' + id) || 'null'); } catch (e) { live = null; }
  if (live) {
    live.t = now; live.atraso = atraso; live.km = km;
    if (d.pos && isFinite(Number(d.pos[0])) && isFinite(Number(d.pos[1]))) live.pos = [round_(Number(d.pos[0]), 5), round_(Number(d.pos[1]), 5), Math.round(Number(d.pos[2]) || 0)];
    st.forEach((x, i) => { if (live.paradas[i]) Object.assign(live.paradas[i], validaParada_(live.paradas[i], Object.assign({}, x))); });
    if (d.fim) { live.fim = true; if (live.desvio) desvioFinalizar_(live, d.trilhaT, live.desvio.desde); }
    const refresh = !d.fim && now - (live.idxT || live.t0) > 3600e3;
    if (refresh) live.idxT = now;
    cache.put('live_' + id, JSON.stringify(live), EXEC.LIVE_S);
    if (refresh) liveIndex_(id, true);   // mantém no índice patrulhamentos longos (> 6 h)
  }
  const sig = digest_(JSON.stringify(st) + '|' + (d.fim ? 1 : 0));
  if (d.fim || d.trilha || cache.get('sig_' + id) !== sig) {
    const res = gestaoLock_(() => {
      const sh = execSheet_(), r = execRow_(sh, id); if (!r) return false;
      const o = execObj_(sh.getRange(r, 1, 1, EXEC.COLS.length).getValues()[0]);
      let paradas = []; try { paradas = JSON.parse(o.paradas || '[]'); } catch (e) { paradas = []; }
      st.forEach((x, i) => { if (paradas[i]) { const v = validaParada_(paradas[i], Object.assign({}, x)); if (!v.inv) delete paradas[i].inv; Object.assign(paradas[i], v); } });
      o.paradas = JSON.stringify(paradas);
      o.cumpridos = paradas.filter(p => p.st === 'ok').length; o.parciais = paradas.filter(p => p.st === 'parcial').length;
      if (atraso !== null) o.atraso_med_min = atraso;
      o.km = km;
      if (d.trilha) o.trilha = String(d.trilha).replace(/[^\x20-\x7e]/g, '').slice(0, EXEC.MAX_TRILHA);
      if (d.fim) { o.fim = horaAgora_(); o.status = 'encerrada'; }
      o.atualizado = agora_();
      sh.getRange(r, 1, 1, EXEC.COLS.length).setNumberFormat('@').setValues([EXEC.COLS.map(c => o[c] == null ? '' : String(o[c]))]);
      return true;
    });
    if (!res) return { ok: false, motivo: 'Execução não encontrada.' };
    cache.put('sig_' + id, sig, EXEC.LIVE_S);
  }
  if (d.fim) liveIndex_(id, false);
  // mudança de rota aprovada pela gestão e ainda não respondida pelo efetivo
  if (live && live.ordem && !live.ordem.resp && !d.fim) return { ok: true, ordem: live.ordem };
  return { ok: true, desvio: !!(live && live.desvio && !d.fim) };
}

/** Patrulhamentos em andamento na área do gestor (posição ao vivo, cumprimento, atraso). */
function execAtivas(token) {
  const s = sessao_(token), cache = CacheService.getScriptCache();
  let list = []; try { list = JSON.parse(cache.get('live_idx') || '[]'); } catch (e) { list = []; }
  const keys = list.map(x => 'live_' + x[0]), got = keys.length ? cache.getAll(keys) : {}, now = Date.now(), out = [];
  keys.forEach(k => { let v = null; try { v = JSON.parse(got[k] || 'null'); } catch (e) { v = null; }
    if (!v || v.fim || !dentro_(s.escopo, v)) return;
    v.semSinalMin = Math.round((now - v.t) / 60000); out.push(v); });
  out.sort((a, b) => (a.cia + a.v).localeCompare(b.cia + b.v));
  return { agora: agora_(), ativas: out };
}

/** Planilhas de arquivo (uma por ano), guardadas nas propriedades do script. */
function arquivosExec_() {
  const p = PropertiesService.getScriptProperties().getProperties(), out = {};
  Object.keys(p).forEach(k => { const m = k.match(/^EXEC_ARQ_(\d{4})$/); if (m) out[m[1]] = p[k]; });
  return out;
}
function lerExec_(sh, de, ate) {
  const n = sh.getLastRow(); if (n < 2) return [];
  const datas = sh.getRange(2, 2, n - 1, 1).getDisplayValues(), linhas = [];
  datas.forEach((x, i) => { const d = x[0]; if (d >= de && d <= ate) linhas.push(i + 2); });
  if (!linhas.length) return [];
  const a = linhas[0], b = linhas[linhas.length - 1];
  const vals = sh.getRange(a, 1, b - a + 1, EXEC.COLS.length).getValues();
  return linhas.map(r => execObj_(vals[r - a]));
}

/** Auditoria: execuções entre duas datas (inclui o arquivo anual quando o período é antigo). */
function execListar(req) {
  req = req || {};
  const s = sessao_(req.token);
  const de = isoOk_(req.de) ? req.de : hoje_(), ate = isoOk_(req.ate) ? req.ate : hoje_();
  if (ate < de) return { ok: false, motivo: 'A data final é anterior à inicial.' };
  let rows = lerExec_(execSheet_(), de, ate);
  const arq = arquivosExec_();
  Object.keys(arq).forEach(ano => { if (ano >= de.slice(0, 4) && ano <= ate.slice(0, 4)) {
    try { const sh = SpreadsheetApp.openById(arq[ano]).getSheetByName('EXECUCOES'); if (sh) rows = lerExec_(sh, de, ate).concat(rows); } catch (e) { /* arquivo removido */ } } });
  rows = rows.filter(o => dentro_(s.escopo, o));
  const limite = 3000, total = rows.length;
  rows = rows.slice(-limite).map(o => { delete o.trilha; return o; });
  return { ok: true, de: de, ate: ate, total: total, linhas: rows, truncado: total > limite };
}
/** Uma execução completa (com a trilha), para ver no mapa. */
function execDetalhe(req) {
  req = req || {};
  const s = sessao_(req.token), id = execId_(req.id);
  const busca = sh => { const r = sh ? execRow_(sh, id) : 0; return r ? execObj_(sh.getRange(r, 1, 1, EXEC.COLS.length).getValues()[0]) : null; };
  let o = busca(execSheet_());
  if (!o) { const arq = arquivosExec_(); for (const ano of Object.keys(arq)) { try { o = busca(SpreadsheetApp.openById(arq[ano]).getSheetByName('EXECUCOES')); } catch (e) { o = null; } if (o) break; } }
  if (!o || !dentro_(s.escopo, o)) return { ok: false, motivo: 'Execução não encontrada.' };
  return { ok: true, exec: o };
}

/** Move para o arquivo anual as execuções mais antigas que RETENCAO_MESES (gatilho mensal). */
function arquivarExecucoes() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(EXEC.SHEET);
  if (!sh || sh.getLastRow() < 2) return 'Nada a arquivar.';
  const hoje = new Date(), corte = Utilities.formatDate(new Date(hoje.getFullYear(), hoje.getMonth() - EXEC.RETENCAO_MESES, 1), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  return gestaoLock_(() => {
    const n = sh.getLastRow(), vals = sh.getRange(2, 1, n - 1, EXEC.COLS.length).getValues().map(execObj_);
    let k = 0; while (k < vals.length && vals[k].data && vals[k].data < corte) k++;
    if (!k) return 'Nada a arquivar.';
    const porAno = {}; vals.slice(0, k).forEach(o => (porAno[o.data.slice(0, 4)] = porAno[o.data.slice(0, 4)] || []).push(o));
    const props = PropertiesService.getScriptProperties();
    Object.keys(porAno).forEach(ano => {
      let arq = null, idArq = props.getProperty('EXEC_ARQ_' + ano);
      if (idArq) { try { arq = SpreadsheetApp.openById(idArq); } catch (e) { arq = null; } }
      if (!arq) { arq = SpreadsheetApp.create('Rota Preventiva — Execuções ' + ano); props.setProperty('EXEC_ARQ_' + ano, arq.getId());
        const s0 = arq.getSheets()[0]; s0.setName('EXECUCOES'); s0.getRange(1, 1, 1, EXEC.COLS.length).setValues([EXEC.COLS]); s0.setFrozenRows(1); }
      const dst = arq.getSheetByName('EXECUCOES');
      porAno[ano].forEach(o => execAppend_(dst, o));
    });
    sh.deleteRows(2, k);
    return k + ' execução(ões) arquivada(s) (anteriores a ' + corte + ').';
  });
}
function instalarArquivamento_() {
  const cache = CacheService.getScriptCache();
  if (cache.get('arq_ok')) return;
  try {
    if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'arquivarExecucoes'))
      ScriptApp.newTrigger('arquivarExecucoes').timeBased().onMonthDay(1).atHour(3).create();
    cache.put('arq_ok', '1', 21600);
  } catch (e) { /* sem permissão de gatilho: o menu da planilha continua disponível */ }
}


/* ======================================================================= */
/*  Administração: calibração do plano rodoviário e atualização dos dados  */
/* ======================================================================= */

/** Situação da calibração: totais, estado do processo e trechos com problema (para corrigir na planilha). */
function calibStatus(token) {
  sessao_(token);
  const ss = SpreadsheetApp.getActiveSpreadsheet(), ctx = cacheGet_('ctx') || loadContext_();
  const rows = planoRows_(ss, ctx);
  if (!rows.length) return { ok: false, motivo: 'A aba PLANO_RODOVIARIO não foi encontrada ou não tem as colunas Rodovia, Início e Fim.' };
  const map = planoCache_().map, resumo = resumoCalibracao_(rows, map), problemas = [], seen = {};
  rows.forEach(s => {
    if (seen[s.key]) return; seen[s.key] = 1;
    const m = map[s.key];
    if (m && m.status && m.status !== 'ok' && !isQuota_(m.status))
      problemas.push({ rod: s.rod, ini: s.ini, fim: s.fim, mun: s.mun, fr: s.fr, di: s.di || '', df: s.df || '', status: m.status, razao: m.razao || '', origem: m.origem || '' });
  });
  const vistos = {}, unicos = rows.filter(s => !vistos[s.key] && (vistos[s.key] = 1));
  const est = calibEstado_();
  if (est.estado === 'rodando' && Date.now() - (est.desdeMs || 0) > 330000) est.estado = 'agendada';   // a execução anterior terminou sem registrar
  return { ok: true, resumo: resumo, estado: est, problemas: problemas.slice(0, 600), totalProblemas: problemas.length,
    comCoordenadas: unicos.filter(s => s.a && s.b).length, trechosUnicos: unicos.length };
}
/** Inicia (ou retoma) a calibração em segundo plano. refazerFalhas: tenta de novo os trechos que falharam. */
function calibIniciar(req) {
  req = req || {};
  sessao_(req.token, true);
  if (req.refazerFalhas) {
    const c = planoCache_();
    if (c.sheet) Object.keys(c.map).forEach(k => {
      const st = c.map[k].status;
      if (/^falha/.test(st) || (req.refazerRevisar && st === 'revisar')) c.sheet.getRange(c.rowOf[k], 4).setValue('');
    });
  }
  const ok = agendarCalib_(1000);
  calibEstado_({ estado: ok ? 'agendada' : 'parada', proxima: ok ? 'em ~1 min' : '',
    msg: ok ? '' : 'Sem permissão para agendar: no editor do Apps Script, execute calibrarPlanoRodoviario uma vez e autorize.' });
  return calibStatus(req.token);
}

/* ---------- envio de planilhas pelo administrador ---------- */
const DADOS_ABAS = {
  DADOS_STV: { nomes: CFG.STV_SHEETS, desc: 'Acidentes (base STV)' },
  IFRV: { nomes: CFG.IFRV_SHEETS, desc: 'Furtos e roubos de veículos' },
  PLANO_RODOVIARIO: { nomes: CFG.PLANO_SHEETS, desc: 'Plano rodoviário (trechos delegados)' },
  VOLUME_TRAFEGO: { nomes: CFG.VOLUME_SHEETS, desc: 'Volume de tráfego (VMD)' },
  ARTICULACAO: { nomes: CFG.ARTICULACAO_SHEETS, desc: 'Articulação das frações' },
  ANEXO_A: { nomes: ['ANEXO_A', 'ANEXO A', 'Anexo A'], desc: 'Municípios × frações (ANEXO A)' },
  BLOQUEIOS: { nomes: CFG.ALERT_SHEETS, desc: 'Bloqueios e alertas' },
  OPERACOES: { nomes: CFG.OPER_SHEETS, desc: 'Operações realizadas (RAT/POG/BOS)' }
};
const UP_MAX_LOTE = 10000;
const CEL_GRANDE = 2e6;   // aba acima disso (linhas × colunas) não guarda cópia para desfazer
function celulas_(sh) { return sh ? sh.getMaxRows() * sh.getMaxColumns() : 0; }
function abaDados_(chave) {
  const d = DADOS_ABAS[chave]; if (!d) throw new Error('Aba de destino inválida.');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return chave === 'OPERACOES' ? operSheet_(ss) : findSheet_(ss, d.nomes);
}
/** Abas que o administrador pode atualizar, com o tamanho atual e se há cópia anterior para desfazer. */
function dadosAbas(token) {
  sessao_(token, true);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return Object.keys(DADOS_ABAS).map(k => {
    const sh = abaDados_(k), bk = ss.getSheetByName('_ANTERIOR_' + k);
    return { chave: k, desc: DADOS_ABAS[k].desc, existe: !!sh, nome: sh ? sh.getName() : k, linhas: sh ? Math.max(0, sh.getLastRow() - 1) : 0,
      cabecalho: sh && sh.getLastRow() ? sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getDisplayValues()[0].filter(String) : [],
      copiaAnterior: bk ? Math.max(0, bk.getLastRow() - 1) : null };
  });
}
function upMeta_(id) {
  const k = 'UP_' + String(id || '').replace(/[^a-f0-9]/g, '');
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(k) || 'null'); } catch (e) { return null; }
}
function upSheet_(id) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('_UP_' + String(id).replace(/[^a-f0-9]/g, ''));
  if (!sh) throw new Error('Envio não encontrado (expirou?). Comece de novo.');
  return sh;
}
/** Começa um envio: cria uma aba temporária oculta com o cabeçalho. */
function dadosIniciar(req) {
  req = req || {};
  sessao_(req.token, true);
  if (!DADOS_ABAS[req.aba]) return { ok: false, motivo: 'Aba de destino inválida.' };
  const cab = (req.cabecalho || []).map(x => limpa_(x, 120));
  if (!cab.length || cab.every(x => !x)) return { ok: false, motivo: 'O arquivo não tem cabeçalho (a primeira linha deve ter os nomes das colunas).' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.getSheets().filter(s => /^_UP_/.test(s.getName())).forEach(s => ss.deleteSheet(s));   // envios abandonados
  // Limite do Google Planilhas: 10 milhões de células. Base grande (ex.: operações) não guarda cópia anterior.
  const alvo = abaDados_(req.aba);
  if (celulas_(alvo) > CEL_GRANDE) { const bk = ss.getSheetByName('_ANTERIOR_' + req.aba); if (bk) ss.deleteSheet(bk); }
  const usadas = ss.getSheets().reduce((t, x) => t + celulas_(x), 0), novas = (Number(req.total) || 0) * cab.length;
  if (usadas + novas > 9.8e6) return { ok: false, motivo: 'A planilha ficaria com ' + (Math.round((usadas + novas) / 1e5) / 10).toString().replace('.', ',') + ' milhões de células, acima do limite do Google (10 milhões). Envie menos colunas ou um período menor, ou apague abas que não são mais usadas.' };
  const id = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
  const sh = ss.insertSheet('_UP_' + id); sh.hideSheet();
  sh.getRange(1, 1, 1, cab.length).setValues([cab]);
  PropertiesService.getScriptProperties().setProperty('UP_' + id, JSON.stringify({ aba: req.aba, modo: req.modo === 'acrescentar' ? 'acrescentar' : 'substituir', cols: cab.length }));
  return { ok: true, id: id };
}
/** Recebe um lote de linhas (até 10.000). */
function dadosLote(req) {
  req = req || {};
  sessao_(req.token, true);
  const meta = upMeta_(req.id);
  if (!meta) return { ok: false, motivo: 'Envio não encontrado. Comece de novo.' };
  const linhas = (req.linhas || []).slice(0, UP_MAX_LOTE).map(r => {
    const o = new Array(meta.cols).fill('');
    (r || []).slice(0, meta.cols).forEach((v, j) => { o[j] = v == null ? '' : typeof v === 'number' || typeof v === 'boolean' ? v : String(v).slice(0, 2000); });
    return o;
  }).filter(r => r.some(v => v !== ''));
  if (!linhas.length) return { ok: true, recebidas: 0 };
  const sh = upSheet_(req.id);
  sh.getRange(sh.getLastRow() + 1, 1, linhas.length, meta.cols).setValues(linhas);
  return { ok: true, recebidas: linhas.length };
}
/** Coluna que identifica o registro (nº da ocorrência / REDS), usada para não duplicar ao acrescentar. */
function colChave_(h) {
  return h.findIndex(x => {
    const k = key_(x).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    return /\b(ocorrencia|reds|boletim|protocolo)\b/.test(k) && !/data|hora|natureza|tipo|desc/.test(k) || k === 'id' || k === 'bo';
  });
}
/** Conclui: substitui a aba (guardando a anterior para desfazer) ou acrescenta sem duplicar. */
function dadosConcluir(req) {
  req = req || {};
  sessao_(req.token, true);
  const props = PropertiesService.getScriptProperties(), id = String(req.id || '').replace(/[^a-f0-9]/g, '');
  const meta = upMeta_(id);
  if (!meta) return { ok: false, motivo: 'Envio não encontrado. Comece de novo.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), up = upSheet_(id), alvo = abaDados_(meta.aba);
  const recebidas = Math.max(0, up.getLastRow() - 1);
  if (!recebidas) { ss.deleteSheet(up); props.deleteProperty('UP_' + id); return { ok: false, motivo: 'Nenhuma linha de dados no arquivo.' }; }
  let out;
  if (meta.modo === 'substituir' || !alvo || alvo.getLastRow() < 2) {
    const nome = alvo ? alvo.getName() : meta.aba;
    const grande = celulas_(alvo) > CEL_GRANDE;
    if (alvo) {
      const velho = ss.getSheetByName('_ANTERIOR_' + meta.aba); if (velho) ss.deleteSheet(velho);
      if (grande) ss.deleteSheet(alvo);   // base grande: sem cópia (limite de células da planilha)
      else { alvo.setName('_ANTERIOR_' + meta.aba); alvo.hideSheet(); }
    }
    up.setName(nome); up.showSheet();
    out = { modo: 'substituir', linhas: recebidas, adicionadas: recebidas, duplicadas: 0, copiaAnterior: !!alvo && !grande, semCopia: grande };
  } else {
    // acrescentar: colunas casadas pelo nome do cabeçalho; ignora linhas já existentes (pelo nº da ocorrência, ou linha idêntica)
    const hA = alvo.getRange(1, 1, 1, alvo.getLastColumn()).getDisplayValues()[0], hU = up.getRange(1, 1, 1, up.getLastColumn()).getDisplayValues()[0];
    const nk = s => key_(s).replace(/[^a-z0-9]/g, '');
    const mapa = hA.map(h => h ? hU.findIndex(u => nk(u) === nk(h)) : -1);
    const faltam = hA.filter((h, j) => h && mapa[j] < 0), sobram = hU.filter(u => u && hA.every(h => nk(h) !== nk(u)));
    if (mapa.filter(x => x >= 0).length < Math.max(2, Math.ceil(hA.filter(String).length / 2))) {
      ss.deleteSheet(up); props.deleteProperty('UP_' + id);
      return { ok: false, motivo: 'As colunas do arquivo não correspondem às da aba ' + alvo.getName() + '. Use "Substituir" ou ajuste o cabeçalho. Colunas da aba que faltam no arquivo: ' + faltam.slice(0, 10).join(', ') };
    }
    const ck = colChave_(hA), novas = up.getRange(2, 1, recebidas, up.getLastColumn()).getValues().map(r => mapa.map(j => j >= 0 ? r[j] : ''));
    const assinatura = r => ck >= 0 ? String(r[ck]).trim() : JSON.stringify(r.map(v => v instanceof Date ? v.getTime() : String(v)));
    const exist = new Set(alvo.getRange(2, 1, alvo.getLastRow() - 1, hA.length).getValues().map(assinatura));
    const add = []; let dup = 0;
    novas.forEach(r => { const a = assinatura(r); if ((ck >= 0 && !a) || !exist.has(a)) { add.push(r); exist.add(a); } else dup++; });
    const grande = celulas_(alvo) > CEL_GRANDE;
    if (add.length) {
      const velho = ss.getSheetByName('_ANTERIOR_' + meta.aba); if (velho) ss.deleteSheet(velho);
      if (!grande) {
        const bk = ss.insertSheet('_ANTERIOR_' + meta.aba); bk.hideSheet();   // cópia para desfazer
        const all = alvo.getDataRange().getValues(); bk.getRange(1, 1, all.length, all[0].length).setValues(all);
      }
      for (let i = 0; i < add.length; i += 5000) { const part = add.slice(i, i + 5000); alvo.getRange(alvo.getLastRow() + 1, 1, part.length, hA.length).setValues(part); }
    }
    ss.deleteSheet(up);
    out = { modo: 'acrescentar', linhas: recebidas, adicionadas: add.length, duplicadas: dup, chave: ck >= 0 ? hA[ck] : '(linha inteira)',
      colunasFaltando: faltam, colunasIgnoradas: sobram, copiaAnterior: add.length > 0 && !grande, semCopia: grande };
  }
  props.deleteProperty('UP_' + id);
  limparCache();
  out.ok = true; out.aba = meta.aba; out.verificacao = verificaAba_(meta.aba);
  return out;
}
/** O que o aplicativo reconhece na aba depois do envio (para o administrador conferir na hora). */
function verificaAba_(chave) {
  try {
    const sh = abaDados_(chave); if (!sh) return null;
    const grande = chave === 'OPERACOES';   // centenas de milhares de linhas: só o cabeçalho
    const ctx = loadContext_(), tb = readTable_(sh, { fracCodes: ctx.codeToFrac, maxRows: grande ? 1 : 0 }), c = tb.columns;
    const rec = Object.keys(c).filter(k => c[k] >= 0).map(k => k + ' = ' + tb.headers[c[k]]);
    const avisos = [];
    if ((chave === 'DADOS_STV' || chave === 'IFRV') && !((c.lat >= 0 && c.lng >= 0) || c.coord >= 0) && !(c.rodovia >= 0 && c.km >= 0)) avisos.push('Sem colunas de localização (Latitude/Longitude ou Coordenadas).');
    if ((chave === 'DADOS_STV' || chave === 'IFRV') && c.data < 0) avisos.push('Sem coluna de data: os modelos de previsão precisam dela.');
    if (chave === 'OPERACOES') {
      const t2 = readTable_(sh, { maxRows: 1, extra: OPER_EXTRA }), xc = t2.extraCols;
      Object.keys(xc).filter(k => xc[k] >= 0).forEach(k => rec.push(k + ' = ' + t2.headers[xc[k]]));
      if (!((c.lat >= 0 && c.lng >= 0) || c.coord >= 0)) avisos.push('Sem Latitude/Longitude: as operações não podem ser comparadas no mapa.');
      if (c.data < 0) avisos.push('Sem coluna de data.');
      if (xc.minutos < 0) avisos.push('Sem coluna de duração (Minutos): cada operação conta 1 h.');
      if (xc.qtd < 0) avisos.push('Sem coluna de efetivo (qtd_bpmrv): cada operação conta 2 policiais.');
    }
    if (chave === 'PLANO_RODOVIARIO' && (c.rodovia < 0 || c.ini < 0 || c.fim < 0)) avisos.push('Faltam as colunas Rodovia, Início e Fim.');
    return { linhas: grande ? Math.max(0, sh.getLastRow() - tb.headerRow) : tb.rows.length, reconhecidas: rec, avisos: avisos };
  } catch (e) { return { erro: String(e.message || e) }; }
}
/** Desfaz o último envio da aba (volta a cópia anterior). */
function dadosDesfazer(req) {
  req = req || {};
  sessao_(req.token, true);
  if (!DADOS_ABAS[req.aba]) return { ok: false, motivo: 'Aba inválida.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), bk = ss.getSheetByName('_ANTERIOR_' + req.aba), alvo = abaDados_(req.aba);
  if (!bk) return { ok: false, motivo: 'Não há cópia anterior desta aba.' };
  const nome = alvo ? alvo.getName() : req.aba;
  if (alvo) ss.deleteSheet(alvo);
  bk.setName(nome); bk.showSheet();
  limparCache();
  return { ok: true };
}


/* ======================================================================= */
/*  Rota dinâmica: o monitor reavalia as viaturas em patrulhamento, propõe */
/*  mudança à gestão; aprovada, o efetivo segue a nova rota ou justifica   */
/*  outro trajeto (desvio acompanhado, com relatório para a gestão).       */
/* ======================================================================= */
const PROP = {
  SHEET: '_PROPOSTAS',
  COLS: ['id', 'criado_em', 'exec_id', 'viatura', 'responsavel', 'cia', 'pelotao', 'grupamento', 'cidade', 'gatilho', 'motivo', 'proposta_json',
         'status', 'decidido_por', 'decidido_em', 'obs_gestao', 'resposta', 'justificativa', 'respondido_em', 'relatorio_json', 'atualizado'],
  INTERVALO_MIN: 15,       // o monitor roda a cada 15 minutos
  RAIO_KM: 15,             // só propõe pontos a até 15 km da viatura
  GANHO: 1.3,              // o ponto novo precisa ter risco ≥ 1,3× o da parada que sai
  CHUVA_P: 0.5,            // probabilidade de chuva (próximas 3 h) para considerar "vai chover"
  RESFRIAR_MIN: 60,        // depois de uma decisão, espera 60 min antes de propor de novo à mesma viatura
  EXPIRA_MIN: 45           // proposta não decidida em 45 min expira (a situação já mudou)
};
function propSheet_() { return gestaoSheet_(PROP.SHEET, PROP.COLS); }
function propLer_() { return gestaoLer_(PROP.SHEET, PROP.COLS); }
function propGravar_(o) { o.atualizado = agora_(); gestaoGravar_(PROP.SHEET, PROP.COLS, o); }
function liveGet_(id) { try { return JSON.parse(CacheService.getScriptCache().get('live_' + id) || 'null'); } catch (e) { return null; } }
function livePut_(lv) { CacheService.getScriptCache().put('live_' + lv.id, JSON.stringify(lv), EXEC.LIVE_S); }
function liveTodos_() {
  const cache = CacheService.getScriptCache();
  let list = []; try { list = JSON.parse(cache.get('live_idx') || '[]'); } catch (e) { list = []; }
  const keys = list.map(x => 'live_' + x[0]), got = keys.length ? cache.getAll(keys) : {};
  return keys.map(k => { try { return JSON.parse(got[k] || 'null'); } catch (e) { return null; } }).filter(v => v && !v.fim);
}
function instalarMonitor_() {
  const cache = CacheService.getScriptCache();
  if (cache.get('mon_ok')) return;
  try {
    if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'monitorarRotas'))
      ScriptApp.newTrigger('monitorarRotas').timeBased().everyMinutes(PROP.INTERVALO_MIN).create();
    cache.put('mon_ok', '1', 21600);
  } catch (e) { /* sem permissão de gatilho */ }
}
/** Probabilidade máxima de chuva nas próximas 3 h para cada ponto [lat, lng] (Open-Meteo, cache de 15 min). */
function chuvaProxima_(pts) {
  const cache = CacheService.getScriptCache(), out = {}, faltam = [];
  pts.forEach(p => { const k = 'chv_' + p[0].toFixed(2) + '_' + p[1].toFixed(2), v = cache.get(k); if (v !== null) out[k] = Number(v); else faltam.push([k, p]); });
  if (faltam.length) {
    try {
      const res = UrlFetchApp.fetchAll(faltam.map(f => ({ url: 'https://api.open-meteo.com/v1/forecast?latitude=' + f[1][0].toFixed(3) + '&longitude=' + f[1][1].toFixed(3) +
        '&hourly=precipitation_probability,precipitation&forecast_hours=3&timezone=auto', muteHttpExceptions: true })));
      res.forEach((r, i) => {
        let p = 0;
        try { const j = JSON.parse(r.getContentText()), h = j.hourly || {}, pr = h.precipitation_probability || [], mm = h.precipitation || [];
          for (let k = 0; k < 3; k++) p = Math.max(p, pr[k] != null ? pr[k] / 100 : 0, mm[k] >= 0.5 ? 0.9 : 0); } catch (e) { p = 0; }
        out[faltam[i][0]] = p; cache.put(faltam[i][0], String(p), 900);
      });
    } catch (e) { faltam.forEach(f => { out[f[0]] = 0; }); }
  }
  return pts.map(p => out['chv_' + p[0].toFixed(2) + '_' + p[1].toFixed(2)] || 0);
}
/**
 * Monitor (gatilho a cada 15 min). Para cada viatura em patrulhamento:
 *  - chuva: se vai chover (próximas 3 h) onde há trechos que comprovadamente têm mais registros com chuva, perto da
 *    viatura e fora da rota, propõe trocar a parada pendente de menor risco por esse trecho;
 *  - bloqueio/interdição/acidente na via (aba BLOQUEIOS ou Waze) junto de uma parada pendente: propõe trocá-la.
 * Uma proposta por viatura por vez; a gestão decide em Gestão ▸ Propostas.
 */
function monitorarRotas() {
  const vivos = liveTodos_().filter(v => v.pos && Date.now() - v.t < 30 * 60000 && (v.cand || []).length);
  if (!vivos.length) return { propostas: 0 };
  const existentes = propLer_(), agoraMs = Date.now();
  // propostas vencidas
  existentes.filter(p => p.status === 'pendente' && agoraMs - Date.parse(String(p.criado_em).replace(' ', 'T') + ':00') > PROP.EXPIRA_MIN * 60000)
    .forEach(p => { p.status = 'expirada'; propGravar_(p); });
  let alertas = []; try { alertas = (getAlertasVia(null).alertas || []).filter(a => /interdi|bloqu|acidente|obra|estrangul/i.test(a.tipo || '')); } catch (e) { alertas = []; }
  let n = 0;
  vivos.forEach(v => {
    const minhas = existentes.filter(p => p.exec_id === v.id);
    if (minhas.some(p => p.status === 'pendente') || (v.ordem && !v.ordem.resp)) return;
    const ultima = minhas.map(p => Date.parse(String(p.decidido_em || p.criado_em).replace(' ', 'T') + ':00')).filter(isFinite).sort().pop();
    if (ultima && agoraMs - ultima < PROP.RESFRIAR_MIN * 60000) return;
    const pend = v.paradas.map((q, i) => Object.assign({ idx: i }, q)).filter(q => q.st === 'pend');
    if (!pend.length) return;
    const chuva = chuvaProxima_((v.regs || []).length ? v.regs : [v.pos]);
    const pReg = r => chuva[Math.max(0, Math.min(chuva.length - 1, r || 0))] || 0;
    const risco = c => c.b * (1 + pReg(c.r) * ((c.rr || 1) - 1));
    const perto = (a, b, m) => distM_([a.la, a.lo], [b.la, b.lo]) <= m;
    // risco atual de cada parada pendente (pelo candidato mais próximo; sem candidato, a mediana)
    const med = v.cand.map(c => c.b).sort((a, b) => a - b)[Math.floor(v.cand.length / 2)] || 1;
    pend.forEach(q => { const c = v.cand.filter(c => perto(c, q, 600)).sort((a, b) => risco(b) - risco(a))[0]; q.risco = c ? risco(c) : med; q.cand = c || null; });
    const naRota = c => v.paradas.some(q => perto(c, q, 1500));
    const livres = v.cand.filter(c => !naRota(c) && distM_([c.la, c.lo], [v.pos[0], v.pos[1]]) <= PROP.RAIO_KM * 1000).sort((a, b) => risco(b) - risco(a));
    let prop = null;
    // 1) bloqueio na via junto de uma parada pendente
    for (const q of pend) {
      const a = alertas.find(a => distM_([a.lat, a.lng], [q.la, q.lo]) <= 500);
      if (a && livres[0]) { prop = { gatilho: 'bloqueio', motivo: 'Alerta na via (' + a.tipo + ') a ' + Math.round(distM_([a.lat, a.lng], [q.la, q.lo])) + ' m de “' + q.n + '”' + (a.desc ? ' (' + a.desc + ')' : '') + '.', sai: q, entra: livres[0] }; break; }
    }
    // 2) chuva: trecho sensível à chuva, perto e fora da rota, bem mais arriscado agora que a parada mais fraca
    if (!prop && livres.length) {
      const c = livres[0], fraca = pend.slice().sort((a, b) => a.risco - b.risco)[0], p = pReg(c.r);
      if (p >= PROP.CHUVA_P && (c.rr || 1) >= 1.3 && risco(c) >= PROP.GANHO * fraca.risco)
        prop = { gatilho: 'chuva', motivo: 'Chuva prevista nas próximas 3 h (' + Math.round(p * 100) + '%) em “' + c.n + '”, onde há ' + c.rr.toFixed(1) + '× mais registros com chuva. ' +
          'Risco agora ' + (risco(c) / Math.max(1e-6, fraca.risco)).toFixed(1) + '× o de “' + fraca.n + '”.', sai: fraca, entra: c };
    }
    if (!prop) return;
    const o = { id: Utilities.getUuid().replace(/-/g, '').slice(0, 10), criado_em: agora_(), exec_id: v.id, viatura: v.v, responsavel: v.r, cia: v.cia, pelotao: v.pelotao,
      grupamento: v.grupamento, cidade: v.cidade, gatilho: prop.gatilho, motivo: prop.motivo, status: 'pendente',
      proposta_json: JSON.stringify({ sai: { idx: prop.sai.idx, n: prop.sai.n, la: prop.sai.la, lo: prop.sai.lo, hi: prop.sai.hi || '', hf: prop.sai.hf || '' },
        entra: { n: prop.entra.n, la: prop.entra.la, lo: prop.entra.lo, rr: prop.entra.rr || 1, b: prop.entra.b },
        pos: v.pos, paradas: v.paradas.map(q => ({ n: q.n, la: q.la, lo: q.lo, st: q.st })) }) };
    gestaoLock_(() => propGravar_(o));
    n++;
  });
  return { propostas: n };
}

/* ---------- gestão ---------- */
function propPublica_(p) {
  let pj = {}, rel = null; try { pj = JSON.parse(p.proposta_json || '{}'); } catch (e) {} try { rel = p.relatorio_json ? JSON.parse(p.relatorio_json) : null; } catch (e) {}
  return { id: p.id, criado: p.criado_em, exec: p.exec_id, viatura: p.viatura, responsavel: p.responsavel, cia: p.cia, pelotao: p.pelotao, grupamento: p.grupamento,
    cidade: p.cidade, gatilho: p.gatilho, motivo: p.motivo, proposta: pj, status: p.status, decididoPor: p.decidido_por, decididoEm: p.decidido_em, obs: p.obs_gestao,
    resposta: p.resposta, justificativa: p.justificativa, respondidoEm: p.respondido_em, relatorio: rel };
}
/** Propostas da área do gestor: pendentes primeiro, depois as dos últimos 7 dias. */
function propostasListar(token) {
  const s = sessao_(token), lim = Utilities.formatDate(new Date(Date.now() - 7 * 864e5), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  const ps = propLer_().filter(p => dentro_(s.escopo, p) && (p.status === 'pendente' || String(p.criado_em) >= lim)).map(propPublica_);
  ps.sort((a, b) => (a.status === 'pendente' ? 0 : 1) - (b.status === 'pendente' ? 0 : 1) || (a.criado < b.criado ? 1 : -1));
  return { agora: agora_(), propostas: ps.slice(0, 200), pendentes: ps.filter(p => p.status === 'pendente').length };
}
/** Leve, para o aviso na tela do gestor (consultado a cada minuto). */
function propostasPendentes(token) {
  const s = sessao_(token), ps = propLer_().filter(p => p.status === 'pendente' && dentro_(s.escopo, p));
  const desvios = propLer_().filter(p => p.status === 'desvio concluído' && dentro_(s.escopo, p) && !p.obs_gestao).length;
  return { n: ps.length, ultima: ps.length ? propPublica_(ps[ps.length - 1]) : null, relatorios: desvios };
}
function propostaDecidir(req) {
  req = req || {};
  const s = sessao_(req.token);
  return gestaoLock_(() => {
    const p = propLer_().find(x => x.id === req.id);
    if (!p || !dentro_(s.escopo, p)) return { ok: false, motivo: 'Proposta não encontrada.' };
    if (p.status !== 'pendente') return { ok: false, motivo: 'Esta proposta já foi ' + p.status + '.' };
    const lv = liveGet_(p.exec_id);
    if (req.aprovar && (!lv || lv.fim)) { p.status = 'expirada'; propGravar_(p); return { ok: false, motivo: 'O patrulhamento já foi encerrado.' }; }
    p.status = req.aprovar ? 'aprovada' : 'recusada'; p.decidido_por = s.nome; p.decidido_em = agora_(); p.obs_gestao = limpa_(req.obs, 300);
    propGravar_(p);
    if (req.aprovar) { let pj = {}; try { pj = JSON.parse(p.proposta_json); } catch (e) {}
      lv.ordem = { prop: p.id, motivo: p.motivo, obs: p.obs_gestao, por: s.nome, sai: pj.sai, entra: pj.entra }; livePut_(lv); }
    return { ok: true };
  });
}
/** Gestor marca o relatório de desvio como lido (com observação opcional). */
function propostaVisto(req) {
  req = req || {};
  const s = sessao_(req.token);
  return gestaoLock_(() => { const p = propLer_().find(x => x.id === req.id); if (!p || !dentro_(s.escopo, p)) return { ok: false };
    p.obs_gestao = limpa_(req.obs, 300) || ('lido por ' + s.nome); propGravar_(p); return { ok: true }; });
}

/* ---------- efetivo ---------- */
/**
 * Resposta do efetivo à mudança aprovada: aceita (a parada é trocada) ou segue outro trajeto com justificativa
 * (o desvio passa a ser registrado em detalhe e gera relatório para a gestão no encerramento).
 */
function execResponderOrdem(d) {
  d = d || {};
  const id = execId_(d.id), lv = liveGet_(id);
  if (!lv || !lv.ordem || lv.ordem.prop !== d.prop) return { ok: false, motivo: 'Não há mudança de rota pendente.' };
  const aceita = !!d.aceita, just = limpa_(d.justificativa, 500);
  if (!aceita && just.length < 10) return { ok: false, motivo: 'Descreva a justificativa (mínimo 10 caracteres).' };
  const o = lv.ordem; o.resp = aceita ? 'aceita' : 'recusada';
  let nova = null;
  if (aceita && o.sai && lv.paradas[o.sai.idx] && lv.paradas[o.sai.idx].st === 'pend') {
    nova = { n: limpa_(o.entra.n, 80), la: round_(Number(o.entra.la), 5), lo: round_(Number(o.entra.lo), 5), tp: 'o', hi: '', hf: '',
      pm: lv.paradas[o.sai.idx].pm || 30, pc: '', st: 'pend', c: '', s: '', d: 0, m: '', mud: o.prop };
    lv.paradas[o.sai.idx] = nova;
    gestaoLock_(() => { const sh = execSheet_(), r = execRow_(sh, id); if (!r) return;
      const ob = execObj_(sh.getRange(r, 1, 1, EXEC.COLS.length).getValues()[0]); let ps = []; try { ps = JSON.parse(ob.paradas || '[]'); } catch (e) {}
      if (ps[o.sai.idx]) { ps[o.sai.idx] = Object.assign({ antes: ps[o.sai.idx].n }, nova); ob.paradas = JSON.stringify(ps); ob.atualizado = agora_();
        sh.getRange(r, 1, 1, EXEC.COLS.length).setNumberFormat('@').setValues([EXEC.COLS.map(c => ob[c] == null ? '' : String(ob[c]))]); } });
  }
  if (!aceita) lv.desvio = { prop: o.prop, desde: Date.now() };
  livePut_(lv);
  gestaoLock_(() => { const p = propLer_().find(x => x.id === o.prop); if (!p) return;
    p.resposta = aceita ? 'aceita' : 'desvio justificado'; p.justificativa = just; p.respondido_em = agora_(); p.status = aceita ? 'cumprindo' : 'em desvio'; propGravar_(p); });
  return { ok: true, nova: nova, idx: o.sai ? o.sai.idx : null };
}
/**
 * Relatório do desvio a partir do trajeto registrado (pontos com hora): paradas = permanência ≥ 5 min num raio de 150 m.
 * trilhaT: [[lat, lng, minutosDesdeOInício], ...]
 */
function relatorioDesvio_(trilhaT, t0) {
  const pts = (trilhaT || []).filter(p => isFinite(p[0]) && isFinite(p[1]) && isFinite(p[2])).slice(0, 3000);
  let km = 0; for (let i = 1; i < pts.length; i++) { const d = distM_(pts[i - 1], pts[i]); if (d < 5000) km += d; }
  const paradas = []; let i = 0;
  while (i < pts.length) {
    let j = i; while (j + 1 < pts.length && distM_(pts[i], pts[j + 1]) <= 150) j++;
    const dur = pts[j][2] - pts[i][2];
    if (dur >= 5) { const sl = pts.slice(i, j + 1); paradas.push({ la: round_(sl.reduce((a, p) => a + p[0], 0) / sl.length, 5), lo: round_(sl.reduce((a, p) => a + p[1], 0) / sl.length, 5),
      chegada: hhmmOf_(t0 + pts[i][2] * 60000), saida: hhmmOf_(t0 + pts[j][2] * 60000), min: Math.round(dur) }); i = j + 1; }
    else i++;
  }
  const dur = pts.length ? pts[pts.length - 1][2] - pts[0][2] : 0;
  return { km: round_(km / 1000, 1), minutos: Math.round(dur), inicio: pts.length ? hhmmOf_(t0 + pts[0][2] * 60000) : '', fim: pts.length ? hhmmOf_(t0 + pts[pts.length - 1][2] * 60000) : '',
    paradas: paradas.slice(0, 60), trilha: pts.filter((p, k) => k % Math.max(1, Math.ceil(pts.length / 800)) === 0).map(p => [round_(p[0], 5), round_(p[1], 5), Math.round(p[2])]) };
}
function hhmmOf_(ms) { return Utilities.formatDate(new Date(ms), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'HH:mm'); }
/** Chamada no encerramento: grava o relatório do desvio e o envia à gestão (Propostas). */
function desvioFinalizar_(lv, trilhaT, t0) {
  if (!lv || !lv.desvio) return;
  const rel = relatorioDesvio_(trilhaT, t0 || lv.desvio.desde);
  gestaoLock_(() => { const p = propLer_().find(x => x.id === lv.desvio.prop); if (!p) return;
    p.relatorio_json = JSON.stringify(rel).slice(0, 45000); p.status = 'desvio concluído'; propGravar_(p); });
}


/* ======================================================================= */
/*  Operações × demanda: onde e quando o efetivo atuou (RAT/POG/BOS da aba */
/*  OPERACOES) comparado com onde e quando os acidentes e crimes ocorrem.  */
/* ======================================================================= */

/** Aba de operações: nomes aceitos ou, na falta, a exportação "tb_ocorrencias..." do Armazém/REDS. */
function operSheet_(ss) {
  const sh = findSheet_(ss, CFG.OPER_SHEETS);
  if (sh) return sh;
  return ss.getSheets().find(s => !/^_/.test(s.getName()) && /^tb ?_?ocorrencias|^operac|^rat\b/.test(key_(s.getName()).replace(/_/g, ' '))) || null;
}
/** Colunas próprias das operações (além das reconhecidas por readTable_). */
const OPER_EXTRA = {
  minutos: /^minutos$|^duracao|tempo (em )?min|^min(utos)? (de )?(operacao|atividade)/,
  qtd: /^qtd|^quantidade (de )?(policiais|militares|efetivo)|^efetivo( empregado)?$|^policiais$/,
  tipoRel: /tipo (de )?relatorio/,
  natCod: /^natureza (principal )?codigo$|^codigo (da )?natureza$|^natureza cod$/,
  natDesc: /^natureza (principal )?descricao$|^descricao (da )?natureza$|^natureza$/,
  opNome: /^nome (da )?operacao$|^operacao descricao$|^operacao$/
};
/**
 * Categoria do registro: 0 = operação/ação preventiva (RAT, operações, palestras), 1 = fiscalização/autuação
 * (infrações de trânsito, flagrantes da fiscalização), 2 = atendimento (acidentes, crimes, BOS e demais).
 */
function operCat_(tipoRel, cod, desc) {
  const t = key_(tipoRel), c = String(cod || '').toUpperCase().trim(), d = key_(desc);
  if (t === 'rat' || /^opera/.test(d) || /^Q/.test(c)) return 0;
  if (/^T[1-9]/.test(c) || /^(aplicacao|dirig|conduz|permitir)/.test(d)) return 1;
  return 2;
}
/**
 * Operações da seleção agregadas (sem nomes de militares), no período p.ini–p.fim (dias desde 1970, horário local):
 *  cel: células de ~1 km [lat, lng] (centro de massa do esforço);
 *  esp: [célula, unidade, categoria, registros, homem-hora] — onde;
 *  esT: [célula, tipo de operação, registros, homem-hora] — onde, por tipo (só operações; tipos menores em "Outras");
 *  hor / sem: [unidade, categoria, hora (0–23) ou dia da semana (0 = dom), registros, homem-hora] — quando;
 *  tip: [tipo, categoria, registros, homem-hora]; fora: [unidade, categoria, município, registros, homem-hora].
 * Filtra pela fração que REGISTROU a operação (o comportamento do efetivo da fração), marcando o que foi feito fora dos seus municípios.
 */
function operacoesAnalise(p) {
  p = p || {};
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = operSheet_(ss);
  if (!sh) return { aba: false, motivo: 'Não há aba de operações (OPERACOES). O administrador pode enviá-la em Gestão ▸ Dados (exportação RAT/POG/BOS, a "tb_ocorrencias").' };
  const sel = { rpm: selectedKey_(p.rpm), cia: selectedKey_(p.cia), pelotao: selectedKey_(p.pelotao), grupamento: selectedKey_(p.grupamento), cidade: selectedKey_(p.cidade) };
  const ini = finite_(p.ini), fim = finite_(p.fim);
  const ck = 'oper_' + digest_(JSON.stringify([sh.getSheetId(), sh.getLastRow(), sh.getLastColumn(), sel, ini, fim]));
  const hit = cacheGet_(ck) || operCacheLer_(ss, ck);
  if (hit) { cacheSet_(ck, hit, 21600); return hit; }
  const ctx = cacheGet_('ctx') || loadContext_(), tz = ss.getSpreadsheetTimeZone();
  const tb = readTable_(sh, { fracCodes: ctx.codeToFrac, extra: OPER_EXTRA }), col = tb.columns, x = tb.extraCols;
  const fracFilter = !!(sel.cia || sel.pelotao || sel.grupamento);
  const out = { aba: true, nome: sh.getName(), linhas: tb.rows.length, usados: 0, semLocal: 0, semData: 0, foraSelecao: 0, foraPeriodo: 0,
    colunas: Object.keys(x).filter(k => x[k] >= 0).map(k => k + '=' + tb.headers[x[k]]), temDuracao: x.minutos >= 0, temEfetivo: x.qtd >= 0,
    dIni: null, dFim: null, cel: [], esp: [], esT: [], hor: [], sem: [], tip: [], fora: [], unid: [], tipos: [] };
  if (!((col.lat >= 0 && col.lng >= 0) || col.coord >= 0)) { out.motivo = 'A aba ' + sh.getName() + ' não tem Latitude/Longitude.'; return out; }
  const recs = [], mUn = {}, mTp = {}, mCel = {}, cel = [], hhTipo = {};
  const idx = (arr, map, v) => { let i = map[v]; if (i === undefined) { i = map[v] = arr.length; arr.push(v); } return i; };
  tb.rows.forEach(r => {
    let lat = null, lng = null;
    if (col.lat >= 0 && col.lng >= 0) { lat = coord_(r[col.lat], 90); lng = coord_(r[col.lng], 180); }
    else { const c = splitCoord_(r[col.coord]); lat = c[0]; lng = c[1]; }
    if (lat === null || lng === null || (lat === 0 && lng === 0)) { out.semLocal++; return; }
    const d = col.data >= 0 ? parseDate_(r[col.data]) : null;
    if (!d) { out.semData++; return; }
    const ds = Utilities.formatDate(new Date(d), tz, 'yyyy-MM-dd'), dp = ds.split('-').map(Number), dia = Math.floor(Date.UTC(dp[0], dp[1] - 1, dp[2]) / 864e5);
    if ((ini !== null && dia < ini) || (fim !== null && dia > fim)) { out.foraPeriodo++; return; }
    const v = rowOwn_(r, tb, ctx), city = v.cidade ? ctx.cities[key_(v.cidade)] : null;
    const rpm = v.rpm || (city ? city.rpm || city.rpmFrac : '') || '';
    if (sel.rpm && key_(rpm) !== sel.rpm) { out.foraSelecao++; return; }
    if (sel.cidade && key_(v.cidade) !== sel.cidade) { out.foraSelecao++; return; }
    const own = FRAC.some(t => v[t]) ? { cia: v.cia, pelotao: v.pelotao, grupamento: v.grupamento } : null;
    const autor = own || candidates_(v, city)[0] || null;   // sem unidade no registro: a fração do município
    if (fracFilter && !(autor && matchFrac_(autor, sel))) { out.foraSelecao++; return; }
    const cat = operCat_(x.tipoRel >= 0 ? r[x.tipoRel] : '', x.natCod >= 0 ? r[x.natCod] : '', x.natDesc >= 0 ? r[x.natDesc] : '');
    let tipo = x.natDesc >= 0 ? String(r[x.natDesc] || '').trim() : '';
    if (!tipo && x.opNome >= 0) tipo = String(r[x.opNome] || '').trim();
    tipo = titleCase_(tipo.toLowerCase().replace(/\s+/g, ' ')).slice(0, 70) || 'Não informado';
    let min = x.minutos >= 0 ? number_(r[x.minutos]) : null;
    if (!(min > 0)) min = cat === 0 ? 60 : 30;   // sem duração (ou inválida): 1 h por operação, 30 min pelos demais
    min = Math.min(min, 720);
    let q = x.qtd >= 0 ? number_(r[x.qtd]) : null;
    if (!(q >= 1)) q = 2;
    q = Math.min(q, 20);
    const hh = min * q / 60;
    let hora = col.hora >= 0 ? getHour_(r[col.hora], tz) : null;
    if (hora === null) hora = Number(Utilities.formatDate(new Date(d), tz, 'H'));
    const ck2 = lat.toFixed(2) + ',' + lng.toFixed(2);
    let ci = mCel[ck2];
    if (ci === undefined) { ci = mCel[ck2] = cel.length; cel.push([0, 0, 0]); }
    cel[ci][0] += lat * hh; cel[ci][1] += lng * hh; cel[ci][2] += hh;
    const naArea = !fracFilter || !city || Object.keys(city.fracs).some(k => matchFrac_(city.fracs[k], sel));
    const ui = idx(out.unid, mUn, autor ? fracLabel_(autor) || 'Sem unidade' : 'Sem unidade');
    if (cat === 0) hhTipo[tipo] = (hhTipo[tipo] || 0) + hh;
    recs.push([ci, ui, cat, tipo, (new Date(Date.UTC(dp[0], dp[1] - 1, dp[2]))).getUTCDay(), hora, hh, naArea ? '' : (v.cidade || '?')]);
    if (out.dIni === null || dia < out.dIni) out.dIni = dia;
    if (out.dFim === null || dia > out.dFim) out.dFim = dia;
    out.usados++;
  });
  // Tipos de operação com mapa próprio: os 15 de maior esforço; os demais somados em "Outras".
  const topT = Object.keys(hhTipo).sort((a, b) => hhTipo[b] - hhTipo[a]).slice(0, 15);
  const add = (m, k, hh) => { const e = m[k] || (m[k] = [0, 0]); e[0]++; e[1] += hh; };
  const esp = {}, esT = {}, hor = {}, sem = {}, tip = {}, fora = {};
  recs.forEach(a => {
    const ti = idx(out.tipos, mTp, a[3]);
    add(esp, a[0] + ',' + a[1] + ',' + a[2], a[6]);
    if (a[2] === 0) add(esT, a[0] + ',' + (topT.indexOf(a[3]) >= 0 ? ti : -1), a[6]);
    add(hor, a[1] + ',' + a[2] + ',' + a[5], a[6]);
    add(sem, a[1] + ',' + a[2] + ',' + a[4], a[6]);
    add(tip, ti + ',' + a[2], a[6]);
    if (a[7]) add(fora, a[1] + ',' + a[2] + ',' + a[7], a[6]);
  });
  const flat = m => Object.keys(m).map(k => k.split(',').map(Number).concat([m[k][0], round_(m[k][1], 1)]));
  out.cel = cel.map(c => [round_(c[0] / (c[2] || 1), 3), round_(c[1] / (c[2] || 1), 3)]);
  out.esp = flat(esp); out.esT = flat(esT); out.hor = flat(hor); out.sem = flat(sem); out.tip = flat(tip);
  out.fora = Object.keys(fora).map(k => { const a = k.split(','); return [Number(a[0]), Number(a[1]), a.slice(2).join(','), fora[k][0], round_(fora[k][1], 1)]; });
  cacheSet_(ck, out, 21600);
  operCacheGravar_(ss, ck, out);
  return out;
}
/**
 * Resultado de cada seleção guardado na aba oculta _CACHE_OPER (chave, data, JSON em blocos de 45 mil caracteres):
 * só a primeira consulta de cada fração lê a base inteira. A chave muda quando a aba de operações muda de tamanho.
 */
const OPER_CACHE = '_CACHE_OPER';
function operCacheLer_(ss, ck) {
  try {
    const sh = ss.getSheetByName(OPER_CACHE); if (!sh || sh.getLastRow() < 1) return null;
    const keys = sh.getRange(1, 1, sh.getLastRow(), 1).getValues();
    for (let i = 0; i < keys.length; i++) if (keys[i][0] === ck) {
      const row = sh.getRange(i + 1, 1, 1, sh.getLastColumn()).getValues()[0];
      return JSON.parse(row.slice(2).join(''));
    }
  } catch (e) { /* cache é só otimização */ }
  return null;
}
function operCacheGravar_(ss, ck, obj) {
  try {
    let sh = ss.getSheetByName(OPER_CACHE);
    if (!sh) { sh = ss.insertSheet(OPER_CACHE); sh.hideSheet(); }
    const json = JSON.stringify(obj), partes = [];
    for (let i = 0; i < json.length; i += 45000) partes.push("'" + json.substr(i, 45000));   // apóstrofo: o bloco fica como texto (não vira número/fórmula)
    if (partes.length > 60) return;
    if (sh.getLastRow() >= 300) sh.deleteRows(1, 100);   // mantém as consultas mais recentes
    sh.appendRow([ck, new Date()].concat(partes));
  } catch (e) { /* cache é só otimização */ }
}
