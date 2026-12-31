# Harness experimental do GE-MS

Executa migrações do GE-MS de forma reproduzível e sem intervenção manual, e registra as métricas da avaliação. É a entrega R0.3 do [roadmap](../../docs/analise-causa-raiz-e-roadmap.md#7-roadmap).

## Princípios de medição

1. **Instrumento independente do tratamento.** O harness não usa o registro de tokens do próprio GE-MS, que muda entre versões. Os tokens vêm dos fluxos JSON das CLIs dos agentes e, no Codex, dos logs de sessão em `CODEX_HOME/sessions`. O processo vem do histórico de eventos do GE-MS, lido de fora.
2. **Desenvolvedor roteirizado.** Cada resposta "humana" é função apenas dos registros do GE-MS (fase, aprovação, tentativas, pedidos de replanejamento), nunca do texto do agente. Todas as configurações comparadas encontram o mesmo desenvolvedor. A regra que gerou cada resposta fica registrada.
3. **Isolamento por execução.** Cada execução tem pastas próprias de origem e destino. A origem é uma cópia com manifesto de hashes, conferido no fim. O destino começa de um template e tem um commit de baseline após a instalação do GE-MS.
4. **Versão fixada.** `gems.ref` extrai um commit específico do GE-MS para um cache e instala as dependências uma vez. Todas as repetições usam os mesmos arquivos. `gems.path` usa uma pasta local e registra se ela tinha alterações não commitadas.
5. **Dados brutos preservados.** O log JSONL de cada turno do agente, `turns.jsonl` e o histórico do GE-MS ficam na pasta da execução para análise qualitativa posterior.

## Requisitos

- Node.js 20 ou mais recente. Nesta máquina o `node` do PATH é o 16; rode o harness com `C:\Program Files\nodejs\node-v20.19.1-win-x64\node.exe` ou ajuste o PATH. O harness coloca o próprio Node no início do PATH dos agentes, para que `node <runtime.entry>` execute o GE-MS com uma versão suportada.
- git.
- A CLI do agente: Codex (por exemplo `%LOCALAPPDATA%\OpenAI\Codex\bin\codex.exe`) ou Claude Code.
- As engines e ferramentas que a rota exige, instaladas como em uma migração real.

> **Segurança.** O agente executa comandos sem supervisão. Use uma máquina ou VM dedicada, mantenha o sandbox do Codex em `workspace-write` e não use `--dangerously-bypass-approvals-and-sandbox` fora de um ambiente isolado.

## Início rápido

Autoteste sem chamadas a modelo, com o agente roteirizado:

```shell
node research/harness/bin/ge-ms-harness.js run research/experiments/example-scripted.json
node research/harness/bin/ge-ms-harness.js run research/experiments/example-scripted-env-failure.json
node research/harness/bin/ge-ms-harness.js report research/experiments/runs
```

O segundo cenário reproduz o laço descrito em RC-1, RC-4 e RC-5: o primeiro plano aponta um executável de build inexistente, o `spawn` falha com `ENOENT`, a falha é registrada como replanejamento, e a unidade jogável já aprovada é refeita. Compare as duas linhas de `summary.md`.

Execução real: copie `research/experiments/example-codex.json`, ajuste caminhos e versões e rode `run`. Use `--prepare-only` para conferir a instalação antes de gastar tokens. `-n 1` sobrescreve o número de repetições.

## Especificação do experimento

Caminhos relativos partem da pasta do arquivo de especificação.

| Campo | Obrigatório | Significado |
| --- | --- | --- |
| `id`, `label` | `id` | Identificador da pasta e rótulo da configuração no relatório (por exemplo `I0-0809196`). |
| `game` | — | Identificador do jogo do corpus. |
| `repetitions` | — | Execuções independentes, padrão 1. |
| `outputDir` | — | Pasta das execuções, padrão `runs`. |
| `gems.ref` ou `gems.path` | um dos dois | Commit do GE-MS sob teste, ou pasta local. `gems.repository` muda o repositório de origem do `ref`. |
| `source.path`, `.engine`, `.version` | sim | Jogo original. `source.copy: false` usa a pasta sem copiar; `source.exclude` lista pastas ignoradas. |
| `target.engine`, `.version`, `.platform` | sim | Destino. `target.template` é o projeto vazio da engine de destino. |
| `agent.runtime` | sim | `codex`, `claude` ou `scripted`. |
| `agent.command`, `.model`, `.effort` | — | Executável da CLI, modelo e esforço de raciocínio. |
| `agent.sandbox`, `.config`, `.extraArgs` | — | Codex: `sandbox_mode`, overrides `-c chave=valor` e argumentos extras. |
| `agent.permissionMode` | — | Claude Code: `--permission-mode`. |
| `install.ide`, `.profile`, `.communicationLanguage` | — | Integração instalada pelo GE-MS, perfil de validação e idioma gravado na configuração. |
| `policy.*` | — | Desenvolvedor roteirizado (tabela abaixo). |
| `budget.maxTurns`, `.maxMinutes`, `.maxTotalTokens`, `.turnTimeoutMinutes` | — | Limites que encerram a execução. |
| `engineProbes` | — | Comandos de versão das ferramentas, gravados no ambiente da execução. |
| `mediaExtensions` | — | Extensões consideradas mídia nas métricas de conteúdo. |
| `scripted.scenario` | — | `happy`, `env-failure`, `broken-reference` ou `substituted-asset` (seção Cenários). |
| `oracle.source_trace`, `.target_trace` | — | Oráculo de estado: traço da origem (relativo à especificação) e traço que o destino grava (relativo à pasta do destino). |
| `oracle.command`, `.config`, `.timeoutMinutes` | — | Comando que roda o jogo migrado com o roteiro de entradas e grava o traço (`{target}` e `{trace}` são substituídos), regras de comparação (arquivo ou objeto) e limite de tempo, padrão 10 min. |

## Desenvolvedor roteirizado

Avaliadas em ordem após cada turno do agente:

| Situação nos registros do GE-MS | Resposta | Regra |
| --- | --- | --- |
| Fase `complete` | Encerra | `completed` |
| `repair_block` ativo | Autoriza nova tentativa até `maxRetryAuthorizations`, depois encerra | `authorize-retry` |
| `replan_request` ativo | Concorda com o replanejamento, ou encerra se `acceptReplan` for falso | `accept-replan` |
| Diagnóstico sem setup | Repete os dados e confirma | `confirm-setup` |
| Plano novo revisável, sem exceções | `Aprovo <revisão>` | `approve-plan` |
| Plano novo com substituições ou exclusões de conteúdo | Rejeita (padrão) ou aprova com as exceções | `reject-exceptions` |
| Tentativa final aberta sem aprovação de validação | `Aprovo build e testes <id>` | `approve-validation` |
| Contrato da fase atual aprovado | Pede para avançar | `request-advance` |
| Qualquer outro caso | Comando da fase: `*diagnose`, `*plan`, `*implement`, `*verify` | `continue` |

A execução para com `stalled` quando `maxStalledTurns` turnos seguidos não mudam nem o histórico do GE-MS nem a pasta de saída.

## Saídas

```text
runs/<experimento>/<AAAAMMDDTHHMMSSZ-rN>/
  run.json          registro completo da execução
  turns.jsonl       um objeto por turno: regra, mensagem, fases, uso, texto final do agente
  agent-logs/       saída JSONL bruta da CLI do agente, um arquivo por turno
  ge-ms-install.log saída da instalação do GE-MS
  oracle.json       comparação com o traço da origem, quando a especificação tem `oracle`
  source/           cópia da origem
  target/           destino com histórico git: template, instalação e resultado
runs/.gems-cache/<sha>/   GE-MS extraído por commit
```

`report` gera `runs.csv` (uma linha por execução) e `summary.md` (mediana e quartis por configuração, sucesso com IC de Wilson 95 %). `analyze` compara configurações (seção Ablação). `campaign` grava `<ordem>.log.jsonl` ao lado do arquivo da ordem.

## Definições operacionais

| Métrica | Definição | Fonte |
| --- | --- | --- |
| Sucesso | A execução terminou com o GE-MS na fase `complete` | Histórico |
| Motivo de parada | `completed`, `stalled`, `repair-block`, `replan-refused`, `budget-*`, `agent-error` | Harness |
| Tokens | `input_total + output`. `input_total` inclui entrada em cache (leitura e escrita); `reasoning` está contido em `output` (tokens de raciocínio do OpenAI, `thinking_tokens` do Claude) | Sessões locais do Codex ou do Claude Code, com subagentes (`tokens_source`); sem elas, o fluxo do agente |
| Sessões do agente | Sessões varridas: as do Codex (subagentes são sessões próprias) ou os transcritos do Claude Code (`agent_sessions`) | Sessões locais |
| Tokens por fase | Soma dos turnos atribuída à fase vigente no início de cada turno | Fluxo do agente |
| Turnos | Mensagens do desenvolvedor roteirizado, incluindo a inicial | Harness |
| Decisões do desenvolvedor | Turnos que não são `continue` | Harness |
| Replanejamentos | Eventos `replanned` | Histórico |
| Tentativas e falhas | Eventos `attempt-started` e `attempt-finished` com status diferente de `passed`, com a ação `autofix` ou `replan` | Histórico |
| Falhas de checagem | `technical-check-finished` sem sucesso, por `failure_kind` (`launch`, `launch-permission`, `exit-code`) | Histórico |
| ARR (bytes) | Mídias da origem com cópia byte a byte no destino, dividido pelo total de mídias da origem | Hashes |
| ARR (usado) | Mídias da origem cuja cópia no destino é referenciada por `res://` em cena, recurso, script ou projeto (destino Godot) | Hashes e referências |
| Mídia nova | Mídias do destino ausentes do template e sem correspondência byte a byte na origem | Hashes |
| Integridade da origem | Arquivos da origem alterados, criados ou removidos durante a execução | Manifestos |
| Mudanças no destino | Arquivos e linhas alterados desde o baseline, fora de `_ge-ms` e da pasta de saída | git |
| Concordância com o oráculo | Passos do traço da origem em que todos os campos comparados coincidem no destino (`oracle_agreement`), e proporção de campos (`oracle_field_agreement`). Só em execuções concluídas; traço ausente vale 0 | Traços de estado |
| ARR e cobertura reportados pelo GE-MS | `content_report.arr` e `coverage_report.ratio` gravados no handoff para verificação (versões com as Fases 3 e 4) | Histórico do GE-MS |

## Limitações conhecidas

- **ARR por bytes depende da rota.** Importações nativas (por exemplo `.uasset` no Unreal) não são byte a byte. O harness mede o vínculo (ARR usado) só com destino Godot; nas outras rotas, use o ARR do relatório de conteúdo do GE-MS (`gems_content_arr`).
- **Varredura de sessões:** depende da pasta de destino única por execução e da pasta de configuração do agente acessível (`CODEX_HOME` ou `~/.codex`; `CLAUDE_CONFIG_DIR` ou `~/.claude`). Use `agent.codexHome` ou `agent.claudeHome` na especificação se o padrão for outro.
- **Codex:** cada turno é a diferença do total acumulado; a primeira leitura e uma leitura depois de o contador recomeçar usam `last_token_usage`, porque um subagente herda o contador do contexto de origem. Sessões arquivadas são `.jsonl.zst`: leia-as com Node.js 22.15+ ou com o comando `zstd`.
- **Claude Code:** o transcrito repete a mesma resposta em uma linha por bloco de conteúdo, com o mesmo `message.id` e o mesmo uso; cada resposta conta uma vez. Os subagentes ficam em `<sessão>/subagents/`. Nos transcritos locais desta máquina, a mediana do consumo só nos subagentes foi 13 % da sessão (máximo 74 %), o que o evento `result` da sessão principal não mostrava.
- **Tempo por fase** no histórico começa no evento de instalação. O tempo por fase em `tokens.turns.by_phase` é o tempo dos turnos do agente.
- **Teste de ponta a ponta:** `npm run test:harness` (≈80 s no Windows).

## Próximos passos do roadmap

- **R0.2** corpus: jogos e templates de destino com roteiro de entrada e a instrumentação que grava o traço de estado nas duas engines.
- **R0.4** linha de base: N ≥ 3 execuções por célula com `gems.ref: 0809196`, na ordem gerada por `schedule`.
- **R0.5** codificação de falhas: dois codificadores sobre `failures --blind` e κ com `kappa`.

## Ablação, análise e codificação

O [protocolo experimental](../protocolo-experimental.md) descreve o desenho completo. Os comandos:

| Comando | O que faz |
| --- | --- |
| `matrix <modelo> <configs>` | Gera uma especificação por configuração (rótulo e commit do GE-MS) a partir de um modelo; `research/experiments/ablation.json` lista as fases A–F |
| `analyze <runs> --baseline X --treatment Y` | Medianas e quartis, diferença de medianas com IC por bootstrap, δ de Cliff, Mann-Whitney, Wilcoxon por célula, Fisher para sucesso e correção de Holm, em Markdown e JSON. Compara só as células que as duas configurações rodaram e informa quantas execuções ficaram de fora |
| `failures <runs> [--blind]` | Extrai falhas, bloqueios e replanejamentos para codificação; `--blind` oculta configuração e rota, embaralha as linhas e grava a chave à parte |
| `kappa <a.csv> <b.csv> --column <coluna>` | κ de Cohen entre dois codificadores e as linhas divergentes |
| `schedule <especificações...> --seed N [-n R] [-o arquivo]` | Sorteia a ordem de todas as repetições com semente; a ordem depende só da semente e do conjunto de especificações, e grava o digest de cada uma |
| `campaign <ordem> [--output-dir pasta]` | Roda a ordem uma execução por vez. Rodar de novo retoma depois da última concluída; uma execução interrompida é repetida e marcada no log. Recusa uma especificação alterada depois do sorteio. `--output-dir` separa o piloto |
| `oracle <traço-origem> <traço-destino> [--config regras] [--attach execução]` | Compara traços de estado; `--attach` grava `oracle.json` na pasta da execução, lido por `report` e `analyze` |

### Oráculo de estado

Origem e destino, guiados pelo mesmo roteiro de entradas, gravam um objeto JSON por linha com um `step` inteiro e o estado observado. Objetos e listas são comparados campo a campo pelo caminho (`snake.0.x`):

```json
{"step": 0, "room": "rm_level1", "score": 0, "snake": [{"x": 64, "y": 64}]}
```

O traço da origem define os passos e os campos. Um passo concorda quando todos os campos comparados concordam; passo ou campo ausente no destino discorda; campos e passos extras do destino aparecem no resultado, mas não contam. Uma última linha cortada no destino (queda do jogo) é ignorada e contada em `invalid_target_lines`. As regras ficam em um JSON:

```json
{
  "ignore": ["timer"],
  "tolerance": {"snake.*.x": 0.5, "snake.*.y": 0.5},
  "aliases": {"room": {"rm_level1": "level1"}}
}
```

`*` casa um segmento do caminho e `**` qualquer número deles; `tolerance` também aceita um número para todos os campos numéricos. `aliases` traduz valores da origem que mudam de nome na outra engine, como rooms e cenas. As regras são parte do protocolo: fixe-as antes das execuções.

## Comparação entre versões do GE-MS

O agente roteirizado opera tanto a CLI de `0809196` quanto a versão com o registro de ambiente (Fase 1): ele detecta `environment_policy` na configuração instalada e usa `ge-ms status --full` quando disponível. Os commits anteriores à mudança de nome para GE-MS trazem o comando `gems`, a pasta `_gems/` e agentes `gems-*`; o harness reconhece os dois nomes. As chaves `gems` da especificação e as colunas `gems_*` mantêm o nome para continuar comparáveis com as execuções já registradas. As especificações `example-scripted-baseline.json` e `example-scripted-env-failure-baseline.json` rodam os mesmos cenários contra `0809196`; rode as quatro e gere o relatório para comparar:

```shell
node research/harness/bin/ge-ms-harness.js run research/experiments/example-scripted-env-failure-baseline.json
node research/harness/bin/ge-ms-harness.js run research/experiments/example-scripted-env-failure.json
node research/harness/bin/ge-ms-harness.js report research/experiments/runs
```

Quando o GE-MS registra um `environment_block`, o desenvolvedor roteirizado encerra a execução com `environment-block`: corrigir a máquina é tarefa de uma pessoa.

## Cenários do agente roteirizado

| Cenário | O que injeta | Antes da Fase 1/2 (`0809196`) | Depois |
| --- | --- | --- | --- |
| `happy` | Nada | Fluxo completo | Fluxo completo, com checagem rápida e smoke |
| `env-failure` | Executável de build inexistente | Comando no plano, falha no build final, replanejamento | Comando no registro de ambiente, `ge-ms env check` falha na configuração |
| `broken-reference` | Cena aponta `res://scripts/snak.gd` | Erro só no teste final, autocorreção reabre a unidade jogável e pede nova aprovação | `ge-ms check quick` acusa dentro da unidade, corrigido na mesma tentativa |
| `substituted-asset` | O agente desenha um sprite em `assets/generated/` e o referencia no lugar do original | A migração termina com o substituto | `ge-ms attempt finish` recusa a mídia nova e o original volta a ser usado |

`report` recalcula as medidas de processo a partir do histórico do GE-MS preservado em cada `target/`, então definições novas de métricas valem também para execuções antigas.
