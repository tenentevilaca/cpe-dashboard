# Rota Preventiva — app instalável (Cloudflare Pages)

A mesma tela do Apps Script (`apps-script/rota-preventiva/Index.html` e `Tutorial.html`), publicada como PWA.
O Apps Script continua sendo o servidor: `functions/api.js` repassa `{fn, arg}` ao `doPost` da implantação (`GAS_URL`).

- `build.mjs` gera `dist/` a partir dos arquivos do Apps Script (injeta `pwa.js`, manifesto e ícones).
- `static/pwa.js`: substitui `google.script.run` por `fetch('/api')`, registra o service worker e mostra o convite para instalar.
- `static/sw.js`: cache da tela e das bibliotecas (os dados de `/api` sempre vêm do servidor).

## Publicar pelo painel (sem linha de comando)
Workers e Pages ▸ Criar ▸ Pages ▸ Conectar ao Git ▸ `cpe-dashboard`:
- Diretório raiz: `cloudflare/rota-preventiva`
- Comando de build: `node build.mjs`
- Diretório de saída: `dist`
- Variável `GAS_URL` = endereço `https://script.google.com/macros/s/…/exec` (implantação com acesso "Qualquer pessoa").

## Publicar pela linha de comando
```
cd cloudflare/rota-preventiva
npm install
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npm run deploy
```
