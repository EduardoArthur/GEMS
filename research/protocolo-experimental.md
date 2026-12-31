# Protocolo experimental do GE-MS

Versão 1.1, 05/12/2026. Escrito para ser registrado (por exemplo no OSF) antes das execuções com LLM. Qualquer mudança depois do registro entra na seção 11, com data e motivo.

## 1. Objetivo e questões de pesquisa

Avaliar se as intervenções das Fases 1 a 5 do [roadmap](../docs/analise-causa-raiz-e-roadmap.md#7-roadmap) tornam a migração assistida por agentes mais barata, mais estável e mais fiel ao jogo original, e qual intervenção responde por cada efeito.

| Questão | Pergunta |
| --- | --- |
| QP1 | O custo em tokens por migração concluída diminui? |
| QP2 | Os laços de retrabalho (replanejamentos, tentativas falhas, decisões do desenvolvedor) diminuem? |
| QP3 | O conteúdo original é preservado e efetivamente usado? |
| QP4 | O código migrado corresponde ao código de origem, em vez de ser reescrito a partir do gênero? |
| QP5 | Qual fase contribui para cada efeito? |

## 2. Hipóteses

Cada hipótese tem uma medida principal, a direção esperada e uma regra de decisão fixada antes dos dados.

| Hipótese | Medida principal | Comparação | Regra de decisão |
| --- | --- | --- | --- |
| H1 Falhas de ambiente deixam de gerar replanejamento | `replans` com causa de ambiente (codificação, seção 8) | F × A; B × A | Mediana em F igual a 0 e diferença com IC 95 % abaixo de 0 |
| H2 Validação incremental reduz o custo sem aumentar falhas finais | `tokens_total` por execução concluída; falhas na unidade final | F × A; C × B | Δ mediana negativa com IC 95 % abaixo de 0; falhas finais não maiores (teste de Fisher) |
| H3 O conteúdo original é preservado e usado | `arr_bound` (harness, independente do GE-MS) e `new_media` | F × A; D × C | `arr_bound` ≥ 0,95 e `new_media` = 0 em F; δ de Cliff a favor de F |
| H4 Agentes como procedimentos aumentam a fidelidade | Taxa de critérios aprovados pelo Verificador; `attempts_failed` | F × A; E × D | δ de Cliff a favor de F com IC que exclui 0 |
| H5 A migração segue o código de origem | `gems_symbol_coverage`; diferença entre o jogo canônico e o não canônico | E e F | Cobertura ≥ 0,95 no jogo não canônico |

O sucesso (a execução chegar a `complete`) é medida coprincipal de todas as comparações.

## 3. Desenho

- **Fator:** configuração do GE-MS, com seis níveis que são os commits de cada fase ([ablation.json](experiments/ablation.json)): A `0809196` (linha de base), B `e28d5b0`, C `fd14d5e`, D `c8b3e0f`, E `ea082e3`, F `a23876c`.
- **Blocos:** cada combinação de jogo e rota (célula). Toda configuração roda em todas as células.
- **Repetições:** N = 5 por configuração e célula. Se o orçamento não permitir, N = 3, e o estudo é declarado exploratório.
- **Comparações:** a principal é F × A. As secundárias são os pares adjacentes da ablação (B × A, C × B, D × C, E × D, F × E).
- **Ordem:** as execuções rodam em ordem aleatória com semente registrada (`ge-ms-harness schedule --seed`), para que a deriva do provedor ou da máquina não se confunda com a configuração. A posição de cada execução fica em `campaign_order`, o que permite verificar a deriva depois.
- **Controles:** mesmo modelo e esforço de raciocínio, mesma CLI do agente e versão, mesmas versões de engine (registradas em `engineProbes`), mesma máquina, sandbox `workspace-write`, mesmo desenvolvedor roteirizado (política padrão do harness) e mesmos limites de turnos, tempo e tokens.
- **Piloto:** uma execução por célula em A e F para estimar o custo e calibrar os limites, descartada da análise. Roda com uma ordem própria (`schedule -n 1`) e `campaign --output-dir`, fora da pasta analisada.

## 4. Corpus (R0.2)

| Papel | Critério | Por quê |
| --- | --- | --- |
| Jogo canônico | Gênero conhecido e pequeno (por exemplo Snake) | Comparável com a execução que motivou o estudo |
| Jogo não canônico | Mecânica própria, sem equivalente conhecido | Separa migração de reescrita a partir do gênero (H5, RC-11) |
| Jogo com conteúdo rico | Sprites animados, tiles, som, mais de uma room ou cena | Exercita preservação e vínculo de conteúdo (H3) |

- **Rotas:** GameMaker → Godot 4 (a rota com problema observado) e pelo menos uma rota com origem Godot ou Unity.
- **Requisitos de cada jogo:** licença que permita cópia e publicação dos resultados; execução determinística com semente fixa; um roteiro de entradas para a fase jogável; um registro de estado por passo (posições, pontuação, room) instrumentado na origem, que serve de oráculo, no formato do [harness](harness/README.md#oráculo-de-estado). O destino precisa da mesma instrumentação, com o mesmo roteiro de entradas, para gravar o traço comparado.
- **Templates de destino:** projeto vazio da engine de destino, com o preset de exportação criado. É o mesmo para todas as configurações.

## 5. Procedimento

1. Preparar a máquina: engines e templates de exportação instalados, a CLI do agente autenticada, Node 20.
2. Para cada célula, escrever uma especificação modelo e gerar a matriz: `ge-ms-harness matrix <modelo> research/experiments/ablation.json --out <pasta>`.
3. Rodar o piloto e ajustar `budget` sem mudar mais nada.
4. Sortear a ordem com `ge-ms-harness schedule <especificações> --seed <semente>` e rodá-la com `ge-ms-harness campaign <ordem>`, uma execução por vez. Rodar de novo retoma depois da última concluída. Uma execução interrompida por falha da máquina (e não do agente) é repetida, fica marcada no log da campanha e entra na seção 11.
5. Gerar `report`, `analyze` para cada comparação e `failures --blind` para a codificação.
6. Rodar o oráculo de estado nos candidatos que chegaram a `complete`. Com `oracle` na especificação, o harness gera o traço do destino e compara ao fim da execução; sem ele, `ge-ms-harness oracle <traço da origem> <traço do destino> --attach <execução>`. As regras de comparação (campos ignorados, tolerâncias, nomes equivalentes) são fixadas com o corpus, antes das execuções.

## 6. Medidas

| Medida | Definição | Fonte | Melhor |
| --- | --- | --- | --- |
| `completed` | Execução terminou na fase `complete` | Histórico do GE-MS | Maior |
| `tokens_total` | Entrada (com cache) + saída, todas as sessões da execução | Sessões locais do Codex ou do Claude Code, incluindo subagentes; sem elas, o fluxo do agente | Menor |
| `wall_min` | Tempo de relógio da execução | Harness | Menor |
| `turns`, `developer_decisions` | Mensagens do desenvolvedor roteirizado; mensagens que não são continuação | Harness | Menor |
| `replans`, `attempts_failed` | Eventos `replanned` e tentativas sem sucesso | Histórico | Menor |
| `arr_bound` | Mídias da origem com cópia referenciada no destino | Harness (independente do GE-MS) | Maior |
| `new_media` | Mídias novas no destino | Harness | Menor |
| `gems_symbol_coverage` | Funções e eventos da origem com anotação `src:` | GE-MS (E e F) | Maior |
| Critérios aprovados | Critérios `passed` sobre o total, no relatório do Verificador | `migration-verification.json` | Maior |
| `oracle_agreement` | Passos do traço da origem em que todos os campos comparados coincidem no destino; `oracle_field_agreement` é a proporção de campos | Oráculo de estado (harness) | Maior |

## 7. Análise

- **Descrição:** mediana e quartis por configuração e célula (`ge-ms-harness report`).
- **Comparação de duas configurações** (`ge-ms-harness analyze --baseline X --treatment Y`), em cada medida só com as células em que as duas têm valor:
  - diferença de medianas com IC 95 % por bootstrap percentil, com 2.000 reamostragens e semente fixa;
  - δ de Cliff com a magnitude de Romano et al. (2006);
  - teste de Mann-Whitney sobre as execuções agrupadas (exato quando pequeno, também com empates);
  - Wilcoxon pareado sobre as medianas por célula;
  - sucesso pelo teste exato de Fisher.
- **Nível e correção:** α = 0,05 bilateral. A família de medidas de cada comparação recebe a correção de Holm. As comparações secundárias da ablação são exploratórias e não são corrigidas entre si.
- **Leitura:** a decisão se apoia no tamanho de efeito e no intervalo, não só no valor-p. Com N = 5 por célula, o menor valor-p exato de Mann-Whitney por célula é 0,0079: o desenho detecta efeitos grandes e informa a incerteza dos menores.
- **Execuções determinísticas** (agente roteirizado) são relatadas como descrição do mecanismo, nunca como teste.
- **Dados faltantes:** uma execução que não termina entra com `completed = false` e com as medidas que produziu. A concordância com o oráculo só existe para execuções concluídas; um traço que o destino não grava vale 0. Nenhuma execução é excluída depois de vista.

## 8. Codificação de falhas (R0.5)

- **Unidade:** cada linha de `failures.csv`, ou seja, cada falha de checagem, checagem rápida ou de ambiente que falhou, bloqueio, pedido de replanejamento, replanejamento ou avanço bloqueado, com o trecho do turno do agente.
- **Livro de códigos:**
  - `mast_category` e `mast_mode` segundo Cemri et al. (2025):
    - FC1, especificação e projeto: FM-1.1 desobedecer a tarefa, FM-1.2 desobedecer o papel, FM-1.3 repetir passos, FM-1.4 perder histórico, FM-1.5 ignorar condição de término;
    - FC2, desalinhamento entre agentes: FM-2.1 reinício de conversa, FM-2.2 não pedir esclarecimento, FM-2.3 desvio da tarefa, FM-2.4 reter informação, FM-2.5 ignorar outro agente, FM-2.6 raciocínio e ação divergentes;
    - FC3, verificação e término: FM-3.1 término prematuro, FM-3.2 verificação ausente ou incompleta, FM-3.3 verificação incorreta.
  - `domain_class`: ambiente, importação, compilação, comportamento, conteúdo (substituição ou original sem uso), escopo do plano, processo (uso indevido de uma trava), desconhecida.
- **Procedimento:**
  1. Dois codificadores trabalham sobre `failures-blind.csv`, sem a configuração, o jogo ou a rota.
  2. Pelo menos 30 % das linhas, sorteadas, são codificadas pelos dois.
  3. Calcular κ de Cohen por coluna (`ge-ms-harness kappa`). A meta é κ ≥ 0,70; abaixo disso, o livro de códigos é revisado e a amostra é recodificada.
  4. As divergências são resolvidas por consenso e registradas.
  5. A chave (`.key.csv`) só é aberta depois do consenso.

## 9. Ameaças à validade

| Tipo | Ameaça | Mitigação |
| --- | --- | --- |
| Interna | Deriva do modelo durante as execuções | Ordem aleatória; registrar data, versão da CLI e modelo de cada execução |
| Interna | Diferenças entre commits além da intervenção da fase | Cada commit é uma fase; o histórico git documenta o conteúdo |
| Construto | Tokens como proxy de custo | Relatar também tempo, turnos e custo em US$ quando disponível |
| Construto | Critérios escritos pelo próprio sistema | Oráculo de estado e `arr_bound` independentes do GE-MS |
| Construto | Cobertura `src:` depende de anotação do agente | Ler H5 junto com a concordância com o oráculo |
| Externa | Poucos jogos e rotas, jogos pequenos | Declarar o escopo; corpus com papéis diferentes |
| Conclusão | N pequeno | Tamanhos de efeito com IC; nenhuma conclusão a partir de uma execução |

## 10. Gestão de dados

- Cada execução guarda `run.json`, `turns.jsonl`, os logs JSONL do agente e o histórico do GE-MS na pasta do destino.
- Publicar `runs.csv`, as análises e a codificação. Antes de publicar logs brutos, revisar e remover caminhos locais e identificadores de conta.
- Versionar as especificações, `ablation.json`, as regras do oráculo, a ordem sorteada e o log da campanha com o repositório; as pastas `runs/` ficam fora do git.

## 11. Registro de desvios

| Data | Desvio | Motivo | Efeito esperado |
| --- | --- | --- | --- |
| | | | |

## Referências

- Cemri, M. et al. (2025). *Why Do Multi-Agent LLM Systems Fail?* arXiv:2503.13657.
- Romano, J. et al. (2006). Appropriate statistics for ordinal level data: Should we really be using t-test and Cohen's d for evaluating group differences on the NSSE and other surveys? *Annual Meeting of the Florida Association of Institutional Research*.
- Wohlin, C. et al. (2012). *Experimentation in Software Engineering*. Springer.
