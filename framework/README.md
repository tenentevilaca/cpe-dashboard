# Plataforma de Policiamento Preditivo (Cloudflare)

Framework para qualquer unidade, município e indicador, derivado da Rota Preventiva (PMRv). Roda só no Cloudflare:
**Workers** (tela + API), **D1** (gestão) e **KV** (bases de ocorrências). Os cálculos pesados (agregação, aprendizagem
de máquina, rotas) rodam no aparelho; o servidor guarda e entrega dados. O app é instalável no celular (PWA).

## Configuração pelo administrador (Gestão)
- **Unidade**: nome, sigla, subtítulo, brasão (vira os ícones do app), cor, hierarquia (ex.: Cia › Pelotão › Setor › Bairro),
  tipo (área ou rodoviário), raio padrão, servidor de rotas (OSRM) e **PIN do efetivo** (opcional).
- **Dados**: exportação do REDS/Armazém (xlsx/csv) lida e comprimida no navegador; só as colunas mapeadas sobem (sem nomes).
- **Área**: município (limite do IBGE), bairros, polígono (desenho ou KML/GeoJSON) ou perímetro; **setores** opcionais.
- **Indicadores**: conjuntos de naturezas (códigos REDS, prefixos `C011*`, textos, exclusões, tipos de relatório), com cor e
  **peso** no risco combinado; catálogo das naturezas da área e modelos prontos (furto, roubo, homicídio, tráfico…).

## Predição
GBM × Binomial Negativa × regra w₂₀₂₆, com validação retroativa e escolha automática; placar com **PAI** (índice de acurácia
preditiva); variáveis: histórico, vizinhança, **repetição próxima** (14 dias, ~700 m), calendário, chuva (Open-Meteo),
cobertura das operações; unidade de análise de ~500 m (área) ou ~1 km (rodoviário).

## Mantido do projeto original
Cartão programa com GPS e validação no servidor, planos do gestor, acompanhamento ao vivo, auditoria, rota dinâmica
(monitor a cada 15 min por Cron Trigger, propostas, ordem ao efetivo, relatório de desvio) e operações × demanda.
Trocas: Google Maps → OSRM (rotas) e Nominatim (vias/endereços); planilha → D1/KV. A calibração do plano rodoviário
continua só na versão Apps Script.

## Instalar
```
cd framework
npm install
CLOUDFLARE_API_TOKEN=... npm run instalar     # cria D1 e KV, publica e define ADMIN_SENHA
npm run publicar                               # atualizações
```
Token com permissões: Workers Scripts Edit, D1 Edit, Workers KV Storage Edit. Desenvolvimento local: `npm run dev`
(com `ADMIN_SENHA` em `.dev.vars`).

## Arquivos
- `src/worker.js`: API (config, sessões, gestores, planos, execuções, propostas, bases, manifesto/ícones) e cron.
- `public/index.html`: a aplicação (tela, motor de dados no navegador, administração, modelos).
- `public/tutorial.html` e `public/manual/`: manual (figuras com dados fictícios).
- `public/sw.js`, `public/pwa.js`: app instalável e cache.
