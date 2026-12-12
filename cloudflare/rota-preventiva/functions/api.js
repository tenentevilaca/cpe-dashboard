/**
 * Ponte entre o app instalável e o Apps Script: repassa {fn, arg} ao doPost da implantação (variável GAS_URL do projeto
 * no Cloudflare) e devolve a resposta JSON. O Apps Script responde com redirecionamento (302) para googleusercontent;
 * o fetch segue o redirecionamento como GET, que é o esperado.
 */
const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export async function onRequestPost({ request, env }) {
  const url = env.GAS_URL;
  if (!url || !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url))
    return json({ ok: false, e: 'O endereço do Apps Script (variável GAS_URL) não está configurado no Cloudflare.' }, 503);
  const body = await request.text();
  let r;
  try {
    r = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, redirect: 'follow' });
  } catch (e) {
    return json({ ok: false, e: 'Não foi possível falar com o Apps Script: ' + (e && e.message || e) }, 502);
  }
  const txt = await r.text();
  if (!r.ok || !/^\s*\{/.test(txt))
    return json({ ok: false, e: 'O Apps Script não respondeu como esperado (HTTP ' + r.status + '). Confira se o código novo foi implantado em uma nova versão, com acesso "Qualquer pessoa".' }, 502);
  return new Response(txt, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export async function onRequestGet({ env }) {
  return json({ ok: true, configurado: !!env.GAS_URL });
}
