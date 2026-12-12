// Gera dist/ a partir do Index.html e do Tutorial.html do Apps Script (a mesma tela, falando com o servidor por /api).
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync } from 'node:fs';
const src = new URL('../../apps-script/rota-preventiva/', import.meta.url), dist = new URL('./dist/', import.meta.url);
rmSync(dist, { recursive: true, force: true }); mkdirSync(dist, { recursive: true });
cpSync(new URL('./static/', import.meta.url), dist, { recursive: true });
const versao = new Date().toISOString().replace(/\D/g, '').slice(0, 12);
const head = `
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0f172a">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black">
  <meta name="apple-mobile-web-app-title" content="Rota PMRv">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/icons/icon-192.png">
  <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
  <script src="/pwa.js?v=${versao}"></script>`;
const prep = (txt, nome) => {
  let h = txt.replace(/<meta name="viewport"[^>]*>\s*/i, '').replace(/<base target="_top">\s*/i, '');
  if (!/<head>/i.test(h)) throw new Error(nome + ': sem <head>');
  return h.replace(/<head>/i, '<head>' + head);
};
writeFileSync(new URL('index.html', dist), prep(readFileSync(new URL('Index.html', src), 'utf8'), 'Index.html'));
writeFileSync(new URL('tutorial.html', dist), prep(readFileSync(new URL('Tutorial.html', src), 'utf8'), 'Tutorial.html'));
writeFileSync(new URL('sw.js', dist), readFileSync(new URL('sw.js', dist), 'utf8').replace('__VERSAO__', versao));
console.log('dist/ pronto · versão', versao);
