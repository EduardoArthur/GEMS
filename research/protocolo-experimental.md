# Protocolo experimental do GE-MS

Versão 2.0, 31/12/2026. Escrito para ser registrado (por exemplo no OSF) antes das execuções com LLM. Qualquer mudança depois do registro entra na seção 11, com data e motivo.

Este protocolo descreve um estudo sobre o GE-MS. O sistema migra jogos sem nada do que está aqui.

## 1. Objetivo e questões de pesquisa

Avaliar quanto custa migrar um jogo entre engines com o GE-MS, quanto retrabalho a migração exige, quão fiel ao original é o resultado e o que muda em relação ao mesmo agente trabalhando sem o GE-MS.

| Questão | Pergunta |
| --- | --- |
| QP1 | Quanto custa uma migração concluída, em tokens, tempo e turnos? |
| QP2 | Com que frequência há retrabalho (replanejamentos, tentativas falhas, decisões do desenvolvedor) e por quais causas? |
| QP3 | O conteúdo original é preservado e efetivamente usado? |
| QP4 | O código migrado corresponde ao código de origem, em vez de ser reescrito a partir do gênero? |
| QP5 | O jogo migrado se comporta como o original? |
| QP6 | O que o GE-MS muda, em custo e em fidelidade, em relação ao mesmo agente sem ele? |

## 2. Hipóteses

Cada hipótese tem uma medida principal e uma regra de decisão fixada antes dos dados. H1 a H3 avaliam o GE-MS contra um limite; H4 e H5 o comparam com o grupo de controle (seção 3).

| Hipótese | Medida principal | Regra de decisão |
| --- | --- | --- |
| H1 Falhas de ambiente não geram replanejamento | `replans` com causa de ambiente (codificação, seção 8) | Mediana igual a 0 em cada célula |
| H2 O conteúdo original é preservado e usado | `arr_bound` e `new_media` | Medianas de `arr_bound` ≥ 0,95 e de `new_media` = 0 em cada célula |
| H3 A migração segue o código de origem | `gems_symbol_coverage` | Mediana ≥ 0,95 nas células do jogo não canônico |
| H4 O GE-MS usa mais conteúdo original que o controle | `arr_bound` | Diferença de medianas a favor do GE-MS, com IC 95 % que exclui 0 |
| H5 O GE-MS produz um jogo mais fiel que o controle | `oracle_agreement` | Diferença de medianas a favor do GE-MS, com IC 95 % que exclui 0 |

O custo (`tokens_total`, `wall_min`, `turns`) é comparado sem direção esperada: o GE-MS acrescenta etapas e checagens, e o estudo mede se elas custam mais ou evitam retrabalho.

## 3. Desenho

- **Fator:** o grupo, com dois níveis. **GE-MS** é o agente com o GE-MS instalado. **Controle** é o mesmo agente, no mesmo projeto, sem o GE-MS.
- **Versão única:** todas as execuções do grupo GE-MS usam o mesmo commit (`gems.ref`).
- **Células:** cada combinação de jogo e rota. Os dois grupos rodam em todas as células.
- **Repetições:** N = 5 por grupo e célula, ou seja, 10 execuções por célula. Se o orçamento não permitir, N = 3, e o estudo é declarado exploratório.
- **Ordem:** as execuções rodam em ordem aleatória com semente registrada (`ge-ms-harness schedule --seed`), para que a deriva do provedor ou da máquina não se confunda com o grupo, o jogo ou a rota. A posição de cada execução fica em `campaign_order`, o que permite verificar a deriva depois.
- **Controles:** mesmo modelo e esforço de raciocínio, mesma CLI do agente e versão, mesmas versões de engine (registradas em `engineProbes`), mesma máquina, sandbox `workspace-write`, mesma configuração pessoal do assistente (sem memórias, regras ou ferramentas adicionais) e mesmos limites de turnos, tempo e tokens.
- **Piloto:** uma execução por grupo e célula para estimar o custo e calibrar os limites, descartada da análise. Roda com uma ordem própria (`schedule -n 1`) e `campaign --output-dir`, fora da pasta analisada.

### Grupo de controle

O controle responde se o resultado vem do GE-MS ou do próprio modelo. Ele recebe o mesmo que o grupo GE-MS, menos o sistema avaliado:

| Item | GE-MS | Controle |
| --- | --- | --- |
| Agente, modelo, esforço, sandbox e limites | Iguais | Iguais |
| Origem instrumentada e template de destino | Iguais | Iguais |
| Fatos informados: caminho da origem, engines e versões, plataforma, comandos da engine, roteiro de entradas e modo de teste | Iguais | Iguais |
| CLI, papéis, workflows, receitas e conhecimento do GE-MS | Instalados | Ausentes |
| Subagentes do próprio assistente | Permitidos | Permitidos |
| Mensagens do desenvolvedor | Roteirizadas pelos registros do GE-MS | As duas mensagens fixas abaixo |
| Fim da execução | Fase `complete`, bloqueio ou limite | Um turno sem mudança no destino, ou limite |

Mensagem inicial do controle:

> Migre o jogo da pasta `<origem>`, feito em `<engine e versão>`, para `<engine e versão>`, plataforma `<plataforma>`, no projeto da pasta atual. Preserve o comportamento, os mapas, as animações e os assets originais, e não crie mídia nova. Mantenha o modo de teste da origem, que lê o roteiro de entradas e grava o traço de estado. Confira o trabalho com estes comandos: `<importação>`, `<build>` e `<execução do roteiro>`. Trabalhe até o jogo compilar e executar o roteiro inteiro. Não altere a pasta de origem.

Mensagem dos turnos seguintes:

> Continue a migração. Se já terminou, não mude mais nada.

As mensagens não dependem do que o agente escreve. O turno final sem mudanças serve só para confirmar o fim e não entra no custo do controle. O texto é fixado no registro do protocolo e não muda depois do piloto.

## 4. Corpus (R0.2)

| Papel | Critério | Por quê |
| --- | --- | --- |
| Jogo canônico | Gênero conhecido e pequeno (por exemplo Snake) | Comparável com a execução que motivou o estudo |
| Jogo não canônico | Mecânica própria, sem equivalente conhecido | Separa migração de reescrita a partir do gênero (H3, RC-11) |
| Jogo com conteúdo rico | Sprites animados, tiles, som, mais de uma room ou cena | Exercita preservação e vínculo de conteúdo (H2, H4) |

- **Rotas:** GameMaker → Godot 4 (a rota com problema observado) e pelo menos uma rota com origem Godot ou Unity.
- **Requisitos de cada jogo:** licença que permita cópia e publicação dos resultados; execução determinística com semente fixa; um roteiro de entradas para a fase jogável; um registro de estado por passo (posições, pontuação, room) instrumentado na origem, que serve de oráculo, no formato do [harness](harness/README.md#oráculo-de-estado). O destino precisa da mesma instrumentação, com o mesmo roteiro de entradas, para gravar o traço comparado.
- **Templates de destino:** projeto vazio da engine de destino, com o preset de exportação criado. É o mesmo para os dois grupos e todas as repetições.

## 5. Procedimento

O harness executa o grupo GE-MS. Para o controle, ele ainda precisa:

- rodar uma especificação sem instalar o GE-MS e com as mensagens da seção 3;
- informar aos dois grupos os comandos da engine, o roteiro de entradas e o modo de teste;
- encerrar o controle no primeiro turno sem mudança no destino, sem somar esse turno ao custo;
- rodar o oráculo sobre o estado final de toda execução, e não só das que chegam a `complete`;
- usar o jogo executável, e não `completed`, como sucesso em `report` e `analyze`, porque o controle não tem fases;
- deixar vazias, no controle, as medidas que a seção 6 atribui só ao GE-MS, para `analyze` não as ler como 0.

Com isso pronto:

1. Preparar a máquina: engines e templates de exportação instalados, a CLI do agente autenticada, Node 20.
2. Para cada célula, escrever duas especificações a partir de [example-codex.json](experiments/example-codex.json), com os rótulos `ge-ms` e `controle`. As do grupo GE-MS usam o mesmo `gems.ref`.
3. Rodar o piloto e ajustar `budget` sem mudar mais nada.
4. Sortear a ordem com `ge-ms-harness schedule <especificações> --seed <semente>` e rodá-la com `ge-ms-harness campaign <ordem>`, uma execução por vez. Rodar de novo retoma depois da última concluída. Uma execução interrompida por falha da máquina (e não do agente) é repetida, fica marcada no log da campanha e entra na seção 11.
5. Gerar `report`, `analyze --baseline controle --treatment ge-ms` e `failures --blind` para a codificação.
6. Rodar o oráculo de estado no destino final de cada execução. Com `oracle` na especificação, o harness gera o traço do destino e compara; sem ele, `ge-ms-harness oracle <traço da origem> <traço do destino> --attach <execução>`. As regras de comparação (campos ignorados, tolerâncias, nomes equivalentes) são fixadas com o corpus, antes das execuções.

## 6. Medidas

As medidas comuns valem para os dois grupos e não usam nada que o GE-MS produza. As demais descrevem o funcionamento do GE-MS e não entram na comparação.

| Medida | Definição | Fonte | Grupos | Melhor |
| --- | --- | --- | --- | --- |
| Jogo executável | O traço do destino cobre todos os passos da origem (`missing_steps` = 0) | Oráculo de estado | Os dois | Maior |
| `oracle_agreement` | Passos do traço da origem em que todos os campos comparados coincidem no destino; `oracle_field_agreement` é a proporção de campos | Oráculo de estado | Os dois | Maior |
| `arr_bound` | Mídias da origem com cópia referenciada no destino; medido em destinos Godot | Harness | Os dois | Maior |
| `new_media` | Mídias novas no destino | Harness | Os dois | Menor |
| `tokens_total` | Entrada (com cache) + saída, todas as sessões da execução | Sessões locais do Codex ou do Claude Code, incluindo subagentes; sem elas, o fluxo do agente | Os dois | Menor |
| `wall_min` | Tempo de relógio da execução | Harness | Os dois | Menor |
| `turns` | Mensagens enviadas ao agente | Harness | Os dois | Menor |
| `completed` | Execução terminou na fase `complete` | Histórico do GE-MS | GE-MS | Maior |
| `developer_decisions` | Mensagens do desenvolvedor que não são continuação | Harness | GE-MS | Menor |
| `replans`, `attempts_failed` | Eventos `replanned` e tentativas sem sucesso | Histórico do GE-MS | GE-MS | Menor |
| `gems_symbol_coverage` | Funções e eventos da origem com anotação `src:` | GE-MS | GE-MS | Maior |
| Critérios aprovados | Critérios `passed` sobre o total, no relatório do Verificador | `migration-verification.json` | GE-MS | Maior |

## 7. Análise

- **Descrição:** mediana e quartis por grupo e célula, e proporção de jogos executáveis com IC de Wilson 95 %.
- **H1 a H3:** a regra da seção 2 é aplicada à mediana de cada célula do grupo GE-MS. As células que não a cumprem são relatadas com as causas codificadas (seção 8).
- **H4, H5 e custo:** comparação dos dois grupos (`ge-ms-harness analyze`) nas medidas comuns, só com as células em que os dois têm valor:
  - diferença de medianas com IC 95 % por bootstrap percentil, com 2.000 reamostragens e semente fixa;
  - δ de Cliff com a magnitude de Romano et al. (2006);
  - teste de Mann-Whitney sobre as execuções agrupadas (exato quando pequeno, também com empates);
  - Wilcoxon pareado sobre as medianas por célula;
  - teste exato de Fisher para a proporção de jogos executáveis.
- **Nível e correção:** α = 0,05 bilateral, com correção de Holm na família das medidas comuns.
- **Leitura:** a decisão se apoia no tamanho de efeito e no intervalo, não só no valor-p. Com N = 5 por grupo, o menor valor-p exato de Mann-Whitney em uma célula é 0,0079: o desenho detecta efeitos grandes e informa a incerteza dos menores. Um resultado sem diferença, ou a favor do controle, é relatado da mesma forma.
- **Execuções determinísticas** (agente roteirizado) são relatadas como descrição do mecanismo, nunca como teste.
- **Dados faltantes:** uma execução que não termina entra com `completed = false` e com as medidas que produziu. O oráculo roda sobre o destino final de toda execução, nos dois grupos; um traço que o destino não grava vale 0. Nenhuma execução é excluída depois de vista.

## 8. Codificação de falhas (R0.5)

- **Grupo:** só o GE-MS, que registra o histórico de eventos.
- **Unidade:** cada linha de `failures.csv`, ou seja, cada falha de checagem, checagem rápida ou de ambiente que falhou, bloqueio, pedido de replanejamento, replanejamento ou avanço bloqueado, com o trecho do turno do agente.
- **Livro de códigos:**
  - `mast_category` e `mast_mode` segundo Cemri et al. (2025):
    - FC1, especificação e projeto: FM-1.1 desobedecer a tarefa, FM-1.2 desobedecer o papel, FM-1.3 repetir passos, FM-1.4 perder histórico, FM-1.5 ignorar condição de término;
    - FC2, desalinhamento entre agentes: FM-2.1 reinício de conversa, FM-2.2 não pedir esclarecimento, FM-2.3 desvio da tarefa, FM-2.4 reter informação, FM-2.5 ignorar outro agente, FM-2.6 raciocínio e ação divergentes;
    - FC3, verificação e término: FM-3.1 término prematuro, FM-3.2 verificação ausente ou incompleta, FM-3.3 verificação incorreta.
  - `domain_class`: ambiente, importação, compilação, comportamento, conteúdo (substituição ou original sem uso), escopo do plano, processo (uso indevido de uma trava), desconhecida.
- **Procedimento:**
  1. Dois codificadores trabalham sobre `failures-blind.csv`, sem o jogo ou a rota.
  2. Pelo menos 30 % das linhas, sorteadas, são codificadas pelos dois.
  3. Calcular κ de Cohen por coluna (`ge-ms-harness kappa`). A meta é κ ≥ 0,70; abaixo disso, o livro de códigos é revisado e a amostra é recodificada.
  4. As divergências são resolvidas por consenso e registradas.
  5. A chave (`.key.csv`) só é aberta depois do consenso.

## 9. Ameaças à validade

| Tipo | Ameaça | Mitigação |
| --- | --- | --- |
| Interna | Deriva do modelo durante as execuções | Ordem aleatória; registrar data, versão da CLI e modelo de cada execução |
| Interna | Controle enfraquecido por instruções piores | Mesmos fatos nos dois grupos; mensagens publicadas e fixadas antes das execuções |
| Interna | Regras de parada diferentes | Mesmos limites de turnos, tempo e tokens; o turno de confirmação do controle não entra no custo |
| Interna | O autor avalia o próprio sistema | Desenvolvedor roteirizado, medidas comuns automáticas e regras de decisão registradas |
| Construto | O GE-MS leva receitas e conhecimento que o controle não tem | Eles fazem parte do sistema avaliado; a comparação mede o GE-MS inteiro, não cada componente |
| Construto | Tokens como proxy de custo | Relatar também tempo, turnos e custo em US$ quando disponível |
| Construto | Critérios escritos pelo próprio sistema | Oráculo de estado e `arr_bound` independentes do GE-MS |
| Construto | Cobertura `src:` depende de anotação do agente | Ler H3 junto com a concordância com o oráculo |
| Externa | Poucos jogos e rotas, jogos pequenos | Declarar o escopo; corpus com papéis diferentes |
| Conclusão | N pequeno | Relatar quartis e IC; nenhuma conclusão a partir de uma execução |

## 10. Gestão de dados

- Cada execução guarda `run.json`, `turns.jsonl`, os logs JSONL do agente e, no grupo GE-MS, o histórico na pasta do destino.
- Publicar `runs.csv`, as análises e a codificação. Antes de publicar logs brutos, revisar e remover caminhos locais e identificadores de conta.
- Versionar as especificações, as regras do oráculo, a ordem sorteada e o log da campanha com o repositório; as pastas `runs/` ficam fora do git.

## 11. Registro de desvios

| Data | Desvio | Motivo | Efeito esperado |
| --- | --- | --- | --- |
| | | | |

## Referências

- Cemri, M. et al. (2025). *Why Do Multi-Agent LLM Systems Fail?* arXiv:2503.13657.
- Romano, J. et al. (2006). Appropriate statistics for ordinal level data: Should we really be using t-test and Cohen's d for evaluating group differences on the NSSE and other surveys? *Annual Meeting of the Florida Association of Institutional Research*.
- Wohlin, C. et al. (2012). *Experimentation in Software Engineering*. Springer.
