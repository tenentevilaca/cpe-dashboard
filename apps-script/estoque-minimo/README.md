# Estoque mínimo e lógica de compra (Google Planilhas + Apps Script)

Template para diagnosticar a criticidade dos materiais e calcular estoque mínimo, estoque
máximo, reserva técnica e a **data limite para iniciar o processo de compra**, considerando
que no setor público a reposição depende de licitação e por isso o estoque zero não se aplica.

## Método

É um modelo híbrido de técnicas consolidadas, ajustado ao documento *A lógica da distribuição na PMMG*:

| Etapa | Técnica | Para que serve aqui |
|---|---|---|
| Classificação | **VED** (Vital/Essencial/Desejável) + **XYZ** (variabilidade), ponderados por pesos (multicritério, tipo AHP simplificado) | Diz *o quanto* proteger cada família |
| Demanda | **Planejamento por direcionador** (consumo por policial, por viatura ou por unidade × efetivo), comparado ao histórico | Estima a demanda mesmo sem histórico e acusa pedido inflado |
| Prazo | **Lead time real medido por fase** (demanda → processo → homologação → empenho → entrega → ponta) | Define por quanto tempo o estoque precisa durar |
| Estoque | **Ponto de pedido com estoque de segurança** (estatístico quando há desvio; senão fator de pulmão) e teto máximo | Gatilho de compra e limite contra acúmulo |
| Permanentes | **Reserva técnica** por taxa de indisponibilidade | Bens duráveis não se gerem por consumo médio (doc. item 11) |
| Compra | Prazo reduzido quando há **Ata de Registro de Preços** vigente | Reduz o estoque necessário sem aumentar o risco |

### Variáveis, critérios e parâmetros

- **Variáveis** (números medidos, entram nas fórmulas): efetivo, viaturas, taxa de consumo por
  policial/viatura/unidade, consumo histórico e desvio, saldo, em trânsito, datas de cada fase do
  processo de compra, prazo da ata, dias de distribuição, parque instalado, taxa de indisponibilidade.
- **Critérios** (nota 1-5 por família, ponderada pelos pesos da aba `PARAMETROS`):
  `ESS` essencialidade para o policiamento, `SEG` risco à segurança na falta, `SUB` dificuldade de
  substituição, `CTL` controle institucional, `VAR` variabilidade, `TR` duração da reposição,
  `TRV` incerteza da reposição. `TR`, `TRV` e `VAR` são **calculados automaticamente** a partir das
  variáveis quando há dados (prazo medido, desvio dos processos, desvio do consumo).
- **Parâmetros** (política do P4): pesos, limites de classe, nível de serviço (z), margens e horizonte de compra.

### Fórmulas

```
Demanda mensal (d)   = efetivo (ou viaturas, ou unidades) × taxa por mês   |  histórico
Tempo de reposição   = prazo da ata (se vigente) | prazo do item | média dos processos | padrão da família
                       + dias de distribuição até a ponta
Estoque de segurança = z × √(LT·σd² + d²·σLT²)          (com desvio do consumo)
                     = d × margem da classe × (1 + reforço se VAR ≥ 4) + d × σLT   (sem desvio)
Estoque mínimo       = d × LT + estoque de segurança    → é o gatilho para iniciar a compra
Estoque máximo       = mínimo + d × horizonte de cobertura da compra
Data limite          = hoje + (saldo + em trânsito − mínimo) / d
Reserva técnica      = parque × taxa de indisponibilidade anual × LT/365 × fator da classe
```

Classe: nota ≥ `lim_operacional` → Operacional; ≥ `lim_funcional` → Funcional; senão Administrativo.
Com `piso_essencial = S`, um item com essencialidade 5 é sempre Operacional.

Cada resultado traz uma **justificativa** em texto (fonte da demanda, origem do prazo, método da
segurança, classe), que é o rastro decisório pedido pelo documento.

## Abas

| Aba | Quem preenche | Conteúdo |
|---|---|---|
| `PARAMETROS` | P4 | Pesos, limites, nível de serviço, margens |
| `FAMILIAS` | Especialista | 99 famílias de criticidade já cadastradas, com notas sugeridas |
| `UNIDADES` | CPELOG + P4 | Uma linha por UEOp; viaturas e frações vêm do CPELOG, **o efetivo é digitado** |
| `ITENS` | CPELOG + almoxarifado | Os materiais do CPELOG já classificados em famílias; taxas, ata e prazos são digitados |
| `PROCESSOS` | Seção de compras | Datas de cada processo; o script calcula a duração das fases |
| `RESULTADOS` | Script | Saída do cálculo (não editar) |

### Valores padrão do sistema (texto cinza)

Na aba `ITENS`, as colunas de base de consumo, taxa de indisponibilidade e as cinco fases do
processo de compra (fase interna, licitação, contratação, entrega e distribuição) vêm preenchidas
com o **padrão do sistema em cinza**. Ao digitar um valor real, ele fica preto e passa a valer.
Apagar a célula devolve o padrão cinza no próximo recálculo. A justificativa de cada item diz se o
prazo usado foi `padrão do sistema`, `fases informadas no item`, `histórico de N processo(s)` ou
`ata de registro de preços`.

A **Qtd. que usa** (padrão = total da base, em cinza) diz quantos policiais, viaturas ou frações usam aquele material; a taxa é multiplicada só por ela. Ex.: um pneu de uma medida usa só as viaturas que rodam com ela (Configurações → Frota por modelo ajuda a contar).

O padrão das fases divide o tempo de compra da família em 20% fase interna, 45% licitação,
10% contratação e 25% entrega, mais 10 dias de distribuição (`DIVISAO_FASES` em `Configuracao.gs`).

### Importação do CPELOG

`Importar do CPELOG` lê (somente leitura) o estoque do Consumo PRO e os bens do BIMG, enquadra
cada material novo numa família e **mescla**: atualiza descrição, saldo e parque, e preserva tudo
o que foi digitado (família corrigida, taxas, ata, fases). Itens que deixarem de existir no CPELOG
ficam no fim da aba com a marca `Não encontrado no CPELOG`. Leva cerca de 30 segundos.

O login e a senha ficam nas **Propriedades do script** (menu `Configurar acesso ao CPELOG`),
nunca no código ou na planilha. Quem tiver permissão de edição no projeto Apps Script pode
vê-los, então mantenha o projeto restrito.

### Cuidados na taxa por base

A base `VIATURA` multiplica pela frota inteira. Para itens que só servem a parte da frota
(pneu de uma medida, filtro de um modelo), use `HISTORICO` ou ajuste a taxa para a frota toda.

## Instalação

Funciona de dois jeitos. Em ambos, os dados vêm do CPELOG pela API (somente leitura).

**A) Projeto Apps Script avulso, publicado como app da web (recomendado)**

1. Em [script.google.com](https://script.google.com) crie um projeto novo.
2. Abra o `Código.gs` que já vem no projeto, apague tudo e cole **todo** o conteúdo de
   `unico/EstoqueMinimo.gs` (é o projeto inteiro num arquivo só, com o painel embutido).
   Não crie outros arquivos e não mexa no manifesto: o Google detecta as permissões sozinho.
   Clique em **Salvar**.
3. **Implantar → Nova implantação → App da Web** (executar como: você; acesso: só você). Autorize.
5. Abra a URL do app. Na primeira vez ele pede o número de polícia e a senha do CPELOG, cria
   sozinho uma planilha no seu Drive para guardar os dados e importa tudo. Depois disso use o
   botão **Atualizar do CPELOG** sempre que quiser os dados mais recentes.
6. Todas as informações ficam no painel, em abas: Diagnóstico, Itens, Famílias e notas, Pesos e
   parâmetros, Unidades e efetivo, Processos de compra. Edite direto na tela e clique em
   **Salvar e recalcular**. O link "abrir planilha de dados" leva à planilha, que também pode ser editada.

Ao alterar o código depois, use **Implantar → Gerenciar implantações → editar → Nova versão**,
senão a URL continua servindo a versão antiga.

**B) Ligado a uma planilha**

Abra uma planilha, **Extensões → Apps Script**, cole o mesmo `unico/EstoqueMinimo.gs` no `Código.gs` e recarregue a planilha.

Quem preferir os arquivos separados (`Calculo`, `Classificacao`, `Configuracao`, `Importacao`,
`Codigo` como *Script* e `Painel` como *HTML*) pode usá-los no lugar do arquivo único, mas nunca
os dois juntos. Depois de mudar um arquivo separado, regenere o único com
`node apps-script/estoque-minimo/unico/gerar.js`.
O menu **Estoque mínimo** faz as mesmas operações (configurar, acesso, importar, recalcular, abrir painel).

Alternativa com [clasp](https://github.com/google/clasp): `clasp create --type webapp` nesta pasta e `clasp push`.

## Testes

O motor de cálculo não depende do Google e pode ser testado localmente:

```bash
node apps-script/estoque-minimo/teste/calculo.test.js
# ponta a ponta contra o CPELOG (somente leitura):
U=<numero> P=<senha> node apps-script/estoque-minimo/teste/importacao.e2e.js apps-script/estoque-minimo
```
