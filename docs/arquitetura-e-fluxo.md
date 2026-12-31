# GE-MS: arquitetura e fluxo completo

Referência da arquitetura, do fluxo e dos comandos do GE-MS.

## 1. A ideia em uma frase

O GE-MS migra um jogo pronto de uma engine para outra com agentes de LLM, mas **quem decide se uma etapa terminou é um CLI determinístico**, não o modelo. Os agentes executam procedimentos; o CLI guarda o estado, confere os registros, roda as checagens e recusa o que não passa.

| Princípio | Como aparece no código |
| --- | --- |
| Estado registrado, não lembrado | Cada mudança é um evento numerado em `_ge-ms/_state/history/`; nenhuma memória de conversa é fonte de verdade |
| Contratos de fase | Para avançar, o CLI confere registros, aprovações e evidências da fase (`migration/migration-contracts.js`) |
| Papéis separados | Quem implementa não verifica, e quem aprova é o desenvolvedor. O CLI confere o papel declarado em `--actor` para abrir, executar e fechar tentativas, liberar um bloqueio, submeter o parecer e, com um plano aprovado, avançar ou replanejar. O nome é declarado, não autenticado: nas aprovações ele só fica registrado |
| Travas que o modelo não contorna | Aprovação por SHA-256 do conteúdo revisado, recusa de mídia nova, bloqueio de ambiente, bloqueio de reparo |
| Conteúdo original verificado | Inventário por hash, cópia determinística e checagem de uso, sem o modelo |
| Validação incremental | Ambiente → rápida → smoke → build e teste, cada nível onde o erro é mais barato |
| Falhas roteadas por classe | Falha de ambiente nunca vira replanejamento; falha repetida bloqueia |

## 2. Visão geral

```mermaid
flowchart LR
  I[ge-ms install] --> S["*init<br/>setup + ambiente"]
  S --> D["Diagnóstico<br/>Analista de Origem"]
  D -->|ge-ms advance| P["Planejamento<br/>Planejador"]
  P -->|aprovação do desenvolvedor<br/>ge-ms advance| M["Implementação<br/>Líder da engine"]
  M -->|ge-ms advance| V["Verificação<br/>Verificador"]
  V -->|ge-ms advance| C[complete]
  V -. critério reprovado .-> R
  M -. falha de escopo .-> R[ge-ms replan]
  R -.-> P
  R -. entradas mudaram .-> D
  M -. falha de ambiente .-> E[environment_block<br/>ge-ms env check]
  E -.-> M
```

O Orquestrador conduz tudo: no começo de cada turno ele roda `ge-ms next`, que diz, a partir do estado registrado, qual papel age, com qual comando e capacidade, e quais comandos de CLI usar.

## 3. Estrutura do repositório

```text
GEMS/
├── bin/ge-ms.js                entrada do CLI (npm bin "ge-ms")
├── src/
│   ├── version.js              versão lida do package.json
│   ├── cli/
│   │   ├── ge-ms.js            registra os comandos
│   │   └── commands/
│   │       ├── ge-ms-install.js     install / reinstall (detecção pelo adaptador, perguntas, instalador)
│   │       └── ge-ms-migration.js   todos os comandos de migração (status, next, env, check, attempt...)
│   └── ge-ms/
│       ├── installer.js        instala módulos, agentes, perfis, configuração, estado inicial
│       ├── engine-adapters.js  registro dos adaptadores de engine e adaptador genérico
│       ├── engine-profiles.js  engines suportadas e carga dos perfis
│       ├── assistants.js       integrações com assistentes (instruções, formato dos agentes, leitor de tokens)
│       ├── assistants/codex-usage.js, claude-usage.js  leitura das sessões do Codex e dos transcritos do Claude Code
│       ├── migration/          fluxo da migração
│       │   ├── migration.js            classe Migration: cada comando de migração é um método
│       │   ├── migration-state.js      histórico de eventos (append-only, um arquivo por evento)
│       │   ├── migration-artifacts.js  leitura e validação dos registros JSON do destino
│       │   ├── migration-contracts.js  contratos de cada fase e transições
│       │   ├── next-action.js          decisão de "próxima ação" a partir do estado
│       │   ├── plan-review.js          renderização do plano para revisão
│       │   └── evidence-runs.js        pacotes de evidência
│       ├── content/            conteúdo e código da origem
│       │   ├── content.js              inventário da origem, transferência, relatório de conteúdo (partes da engine vêm do adaptador)
│       │   ├── coverage.js             cobertura de símbolos por anotações src:
│       │   ├── languages.js            linguagens de script (extensões e padrão de declaração), compartilhadas entre engines
│       │   └── source-description.js   adaptador de uma engine de origem desconhecida, a partir da descrição em JSON
│       ├── checks/             checagens e falhas
│       │   ├── environment.js          registro de ambiente e ge-ms env check
│       │   ├── technical-checks.js     execução de comandos (build, teste, preflight, smoke, quick)
│       │   ├── static-checks.js        checagem genérica (JSON) + checagens do adaptador
│       │   ├── quick-checks.js         ge-ms check quick com cache por conteúdo
│       │   └── failure-classes.js      classe, assinatura e resumo de falhas
│       ├── usage/              medição opcional de tokens, independente do assistente
│       │   ├── token-usage.js, automatic-usage.js, usage-counters.js  registros, relatórios e contadores
│       │   └── session-logs.js         o que os logs de sessão têm em comum: leitura (inclusive .jsonl.zst), intervalos e registros
│       ├── shared/             apoio usado pelos outros grupos
│       │   ├── project-files.js        utilitários de arquivo do núcleo e dos adaptadores
│       │   └── output-records.js       gravação de registros sem sobrescrever
│       ├── ide-configs/instructions.md  bloco de instruções gerenciado por IDE
│       ├── core/               módulo core: o Orquestrador
│       ├── modules/migration/  módulo migration
│       │   ├── agents/         Analista de Origem, Planejador, Especialista de Engine, Verificador
│       │   ├── workflows/      diagnosis, planning, implementation, verification (workflow.yaml + instructions.md)
│       │   ├── templates/      modelos dos registros JSON e guia de roteamento de engine
│       │   ├── knowledge/      pacotes de conhecimento por engine
│       │   └── recipes/        receitas por rota (origem-para-destino)
│       └── engine-profiles/<engine>/  tudo o que é da engine: perfil YAML, agentes (líder + consultores)
│                                    e adapter.js (código sem engine); GameMaker tem também project-records.js
├── tools/
│   ├── installer/lib/          compilador de agentes, IDE, arquivos, .gitignore
│   └── validator/              validador AJV e schemas (agente, workflow, perfil, registros)
├── research/                   harness, protocolo experimental e especificações
├── scripts/                    execução dos testes, lint de Markdown e validação de schemas
├── tests/                      unit, integration, package e harness
└── docs/                       documentação, análise e ADRs
```

## 4. Instalação (`ge-ms install`)

O desenvolvedor roda o instalador na raiz do projeto de destino, um projeto vazio da engine de destino.

1. **Escolhas.** Cada adaptador reconhece os marcadores da sua engine (`.uproject`, `project.godot`, `ProjectSettings/ProjectVersion.txt`, `.yyp`); `--engine` escolhe explicitamente. Pergunta o assistente (`--ide`: codex, claude-code, cursor, vscode, windsurf, none) e o perfil de validação (`--profile`: standard ou audit). Não há assistente padrão: com `--yes`, uma instalação nova exige `--ide`, e uma reinstalação usa o salvo.
2. **Módulos.** `GemsInstaller` copia `core` e `migration` para `_ge-ms/`; o manifesto lista exatamente o que foi copiado. A instalação conhece o destino, não a origem (que o setup nomeia depois), e `distributes` escolhe o que vai: as receitas que terminam no destino (`*-to-<destino>.md`), o pacote de conhecimento completo do destino e só o `project-format.md` das outras engines, que o Analista de Origem usa para ler a origem. Os perfis de todas as engines vão, porque o diagnóstico usa o perfil da origem.
3. **Perfis e agentes da engine.** Os quatro perfis vão para `_ge-ms/migration/engine-profiles/`; os agentes do perfil de destino (líder e consultores) vão para `_ge-ms/migration/agents/`. O nível de suporte do perfil é impresso.
4. **Compilação.** `AgentCompiler` transforma cada `*.agent.yaml` em Markdown (`*.md`): persona, contexto (`model`, `reads`, `never_read`), menu, ações e as capacidades como procedimentos.
5. **Configuração.** `_ge-ms/_config/project-config.yaml` recebe a engine, a lista `engine_specialists` e os limites:

   | Campo | Valor | Efeito |
   | --- | --- | --- |
   | `max_replans` | 2 | Orçamento de replanejamentos |
   | `smoke_budget` | 3 | Execuções de smoke por tentativa, sem aprovação |
   | `settings.output_folder` | `_ge-ms-output` | Pasta dos registros |
   | `runtime.entry` | caminho | Entrada do CLI, usada quando `ge-ms` não está no PATH |

6. **`.gitignore`** da engine, quando o destino não tem um.
7. **Estado inicial.** O instalador registra as mídias que o template já tem (`destination_baseline`) e grava o evento 1, `initialized`, na fase `diagnosis`.
8. **Assistente e manifesto.** `installIdeConfig` escreve as instruções e os registros de agente conforme o descritor do assistente em `assistants.js`: arquivo de instruções, pasta de agentes e formato (TOML no Codex, Markdown com frontmatter nos outros). `_ge-ms/_config/manifest.yaml` lista tudo o que foi distribuído.

Reinstalar (`ge-ms reinstall`) atualiza agentes, workflows e instruções gerenciadas e preserva histórico, registros e personalizações. O que a instalação anterior distribuiu em `_ge-ms/` e esta não distribui mais (uma receita de outra rota, um arquivo que mudou de lugar) é removido, conforme o manifesto anterior; configuração, estado e arquivos que o GE-MS não listou ficam intactos.

**O que fica no destino:**

```text
<destino>/
├── _ge-ms/
│   ├── _config/project-config.yaml, manifest.yaml
│   ├── _state/history/000000000001.json ...   um evento por arquivo
│   ├── core/agents/ge-ms-orchestrator.agent.yaml + .md
│   └── migration/
│       ├── agents/          papéis + líder e consultores da engine (.agent.yaml + .md)
│       ├── workflows/       diagnosis, planning, implementation, verification
│       ├── templates/       setup, environment, source-description, diagnosis, plan, implementation, verification (.json), route-mapping.md, engine-specialists.md
│       ├── knowledge/       <destino>/ completo; nas outras engines, só project-format.md
│       ├── recipes/         só as rotas que terminam no destino (por exemplo, num projeto Godot: gamemaker-2026-to-godot-4.md)
│       └── engine-profiles/ <engine>.yaml
├── _ge-ms-output/           registros da migração (§8)
└── AGENTS.md / CLAUDE.md / .cursor / .github / .windsurf   conforme o assistente
```

## 5. Estado, eventos e contratos

### 5.1 Histórico de eventos

`MigrationState` grava cada mudança como `_ge-ms/_state/history/<sequência de 12 dígitos>.json`, com `sequence`, `timestamp`, `phase`, `type`, `actor`, os detalhes e o **estado completo** depois da mudança. A gravação é atômica (arquivo temporário + `link`): dois processos não conseguem gravar a mesma sequência. O estado atual é o do último evento; `ge-ms history` lê todos.

| Evento | Quando |
| --- | --- |
| `initialized` | Instalação |
| `environment-checked` | `ge-ms env check` |
| `source-scanned` | `ge-ms source scan` |
| `plan-approved` | `ge-ms approve` |
| `phase-advanced` / `advance-blocked` | `ge-ms advance` com ou sem sucesso |
| `attempt-started` / `attempt-finished` / `attempt-abandoned` | Ciclo de vida de uma tentativa |
| `quick-check` | `ge-ms check quick`, também dentro de `attempt finish` |
| `assets-transferred` | `ge-ms assets transfer` |
| `project-registered` | `ge-ms project register` (engines com registro de projeto: GameMaker) |
| `content-checked` / `coverage-checked` | `ge-ms check content` / `ge-ms check coverage`, ou no handoff |
| `final-validation-approved` | `ge-ms attempt approve-validation` |
| `technical-check-started` / `technical-check-finished` | `ge-ms attempt run` (smoke, build, teste) |
| `repair-retry-authorized` | `ge-ms attempt allow-retry` |
| `replanned` | `ge-ms replan` |
| `verification-submitted` | `ge-ms verification submit` |

Campos principais do estado: `phase`, `approval` (revisão, digest do plano, digest de cada unidade), `attempts`, `environment_check`, `source_inventory`, `destination_baseline`, `environment_block`, `repair_block`, `replan_request`, `failure_signatures`, `replan_count`, `carryover`, `verification_submission` e `failed_criteria` (critérios reprovados que o próximo plano precisa responder).

### 5.2 Contratos de fase

`ge-ms validate` confere o contrato da fase sem mudar nada; `ge-ms handoff` mostra o que o próximo papel recebe e os bloqueios; `ge-ms advance` confere de novo e grava a transição.

| Transição | Recebe | O CLI exige |
| --- | --- | --- |
| diagnosis → planning | Planejador | Setup válido, checagem de ambiente aprovada para o registro atual, inventário da origem, diagnóstico com cenários de referência, conteúdo autoral coberto (ou excluído com motivo) e bloqueios declarados |
| planning → implementation | Líder da engine | Diagnóstico aceito, unidades e dependências válidas, checagens que referenciam o ambiente por `uses`, critério de equivalência obrigatório, mapeamento do conteúdo em escopo e aprovação do conteúdo exato do plano |
| implementation → verification | Verificador | Tentativa aprovada e atual para cada unidade, arquivos iguais aos registrados, evidência técnica íntegra, nenhuma mídia nova, nenhum original ausente ou sem uso; grava `content_report` e `coverage_report` |
| verification → complete | Desenvolvedor | Plano e candidato iguais aos verificados, resultado para todo critério, critérios obrigatórios aprovados, evidência para todo resultado aprovado |

### 5.3 `ge-ms next`

`migration/next-action.js` decide a próxima ação só com o estado e o contrato, nesta ordem:

1. Bloqueio de ambiente → Orquestrador mostra a falha; corrigir e `ge-ms env check`.
2. Bloqueio de reparo → Orquestrador pergunta ao desenvolvedor: nova correção (`attempt allow-retry`) ou replanejamento.
3. Pedido de replanejamento, do Especialista ou do Verificador → Orquestrador explica e, com acordo, `ge-ms replan`.
4. Por fase:
   - **diagnosis:** sem setup → `*init`; ambiente sem checagem aprovada → `ge-ms env check`; sem inventário → Analista roda `ge-ms source scan`; sem diagnóstico ou com bloqueios → Analista escreve ou corrige; senão, handoff.
   - **planning:** sem plano (ou revisão substituída) → Planejador; sem aprovação → `*review`; aprovado e válido → handoff.
   - **implementation:** tentativa aberta na unidade final sem aprovação de validação → `*review-validation`; tentativa aberta → líder continua (`assets transfer`, `check quick`, `attempt finish`, ou build e teste na final); sem tentativa → abrir a próxima unidade pronta; tudo aprovado → handoff.
   - **verification:** Verificador avalia e envia o relatório; depois, handoff.

A resposta traz `role`, `agent`, `command`, `capability`, `cli`, a unidade e a tentativa, e `waits_for_developer` quando a decisão é do desenvolvedor.

## 6. Agentes e engines

Os agentes são YAML (validados por `agent.schema.json`) compilados para Markdown na instalação. Os papéis e os líderes são **procedimentos**: cada capacidade tem objetivo, entradas, conhecimento a carregar, passos numerados, `done_when`, `reject_if`, escalonamento e saída. `model` diz qual tipo de agente do modelo Prometheus o agente implementa.

### 6.1 Papéis

| Agente | Tipo no modelo | Capacidades | Comando do menu |
| --- | --- | --- | --- |
| `ge-ms-orchestrator` | Orquestrador | `dispatch-next`, `configure-migration`, `verify-environment`, `report-progress`, `obtain-approval`, `route-failure`, `run-phase-transition` | `*next`, `*init`, `*status`, `*handoff`, `*review`, `*approve`, `*review-validation`, `*approve-validation`, `*resume`, `*diagnose`, `*plan`, `*implement`, `*verify` |
| `ge-ms-source-analyst` | Analista de Origem | `describe-source` (origem sem adaptador), `inventory-source`, `diagnose-behavior`, `define-scenarios` | `*diagnose` |
| `ge-ms-migration-planner` | Planejador de Migração | `assess-route`, `map-content`, `plan-units`, `derive-criteria` | `*plan` |
| Líder da engine (`godot-gdscript-lead`, `gamemaker-gml-lead`, `unity-csharp-lead`, `ue5-programmer-lead`) | Especialista de Destino | `port-unit`, `deliver-candidate` | `*implement` |
| `ge-ms-engine-specialist` | Especialista de Destino | `port-unit`, `deliver-candidate`, `consult-engine` | `*implement`, `*consult` (sem líder para a linguagem, ou questão da engine de origem) |
| `ge-ms-equivalence-verifier` | Verificador de Equivalência | `judge-equivalence` | `*verify` |

Os comandos `*diagnose`, `*plan`, `*implement` e `*verify` do Orquestrador despacham para o papel dono; o Orquestrador não executa o trabalho dos outros papéis.

### 6.2 Consultores por engine

Cada perfil traz, além do líder, consultores somente leitura acionados por `use_when` em `engine_specialists`: um coordenador (dependências entre domínios), um arquiteto (limites e ciclo de vida) e especialistas de cena, room ou Blueprint. Eles respondem perguntas delimitadas com uma recomendação e não mudam o destino. São agentes curtos (cerca de 150 a 220 palavras, uma ação `consult`), ainda não convertidos em procedimentos, e não aparecem no modelo de cinco papéis (pendente da conferência com o diagrama, R0.1).

| Engine | Líder | Consultores |
| --- | --- | --- |
| Godot 4 | `godot-gdscript-lead` | `godot-architect`, `godot-node-specialist`, `engine-coordinator-godot` |
| GameMaker | `gamemaker-gml-lead` | `gamemaker-architect`, `gamemaker-room-specialist`, `engine-coordinator-gamemaker` |
| Unity 6 | `unity-csharp-lead` | `unity-architect`, `unity-prefab-specialist`, `engine-coordinator-unity` |
| Unreal 5 | `ue5-programmer-lead` | `ue5-architect`, `ue5-systems-specialist`, `ue5-blueprint-specialist`, `engine-coordinator` |

### 6.3 Conhecimento sob demanda

- **Perfis de engine** (`engine-profile.yaml`): orientação por fase (`source_diagnosis`, `target_planning`, `target_implementation`, `target_verification`), `consult_when`, `environment` (ferramenta, preflight, build, teste, quick, smoke) e `support` (nível L1–L4).
- **Pacotes de conhecimento** (`knowledge/<engine>/`): formato de projeto, importação de assets e catálogo de erros (assinatura → classe → correção). Existem para as quatro engines, com os mesmos três arquivos.
- **Receitas** (`recipes/<origem>-to-<destino>.md`): tabelas de estrutura, ciclo de vida, variáveis embutidas, modos de mapeamento de conteúdo e dicas de verificação. Existem para cada par ordenado das engines suportadas (12 rotas), e a instalação copia as que terminam no destino. As rotas que partem do Unreal explicam como ler a lógica de Blueprint e exportar os assets guardados em `.uasset` binários; as que chegam ao GameMaker registram a mudança de dimensão quando a origem é 3D.
- **Templates** (`templates/`): o formato de cada registro JSON e o guia de roteamento `engine-specialists.md`.

Uma capacidade nomeia os arquivos que carrega; o resto não entra no contexto.

### 6.4 Adaptadores de engine

O núcleo não compara IDs de engine. O que muda por engine e roda sem ela fica em `engine-profiles/<engine>/adapter.js`, junto do perfil e dos agentes, e o registro descobre os adaptadores pelas pastas: adicionar uma engine é adicionar uma pasta. O adaptador traz marcadores de detecção, pastas geradas e `.gitignore`, quais registros são conteúdo autoral, o grafo de referências do projeto, as checagens estáticas, as mensagens de falha das ferramentas da engine, o passo extra da transferência (`.meta` do Unity, script de importação do Unreal), o registro de projeto (GameMaker), os arquivos de evento e os arquivos de projeto que os comandos do ambiente exigem (presets de exportação do Godot). Uma engine sem adaptador recebe o genérico: só mídia é conteúdo, vínculos ficam `unknown` e só a checagem de JSON roda. Como origem, uma engine sem adaptador é descrita como dados em `source-description.json` (linguagens, padrões de conteúdo, padrões de referência com a pasta de onde resolvem e pastas geradas); um jogo sem engine, como Java com Swing, é descrito da mesma forma, e `content/source-description.js` constrói dela um adaptador com a mesma interface; o diagnóstico só passa com essa descrição.

| Engine | Grafo de referências | Passo extra na transferência | Registro de projeto |
| --- | --- | --- | --- |
| Godot 4 | Caminhos `res://` | — | — |
| GameMaker | `"path"` nos `.yy`/`.yyp` e arquivos da pasta do recurso | — | `.yyp` e `eventList` |
| Unity 6 | GUIDs dos `.meta` | `.meta` com GUID estável | — |
| Unreal 5 | — (binário: `unknown`) | `unreal-import.py` para importações nativas | — |

## 7. O fluxo passo a passo

### 7.1 Configuração (`*init`, Orquestrador)

1. Confirma com o desenvolvedor caminho da origem, engines e versões, plataforma e perfil de validação → `_ge-ms-output/migration-setup.json`.
2. Escreve `migration-environment.json` a partir do template e da orientação `environment` do perfil: ferramentas (executável, argumentos de versão) e checagens com `kind` `preflight`, `quick`, `smoke`, `build` e `test`.
3. `ge-ms env check` primeiro grava os arquivos de projeto que os comandos registrados exigem e que um projeto novo não tem, pelo adaptador da engine de destino, sem alterar os existentes (no Godot, os presets de `export_presets.cfg` que os comandos de exportação nomeiam). Depois localiza cada executável, confere versões, roda os preflights (por exemplo uma importação headless) e grava `environment-checked`, com logs em `environment-checks/`. Falhas aparecem aqui, com classe e resumo, antes de existir plano.

### 7.2 Diagnóstico (`*diagnose`, Analista de Origem)

0. Se o GE-MS não tem adaptador para a engine de origem, o Analista primeiro a descreve em `source-description.json` (capacidade `describe-source`, que o `ge-ms next` indica). A varredura usa essa descrição, e o handoff é recusado sem ela, se ela mudou depois da varredura ou se uma extensão declarada não corresponde a nenhum arquivo.
1. `ge-ms source scan` calcula o hash de todo arquivo da origem, classifica o conteúdo autoral (assets, mapas, animações) e lista quem referencia cada item → `source-inventory.json`, evento `source-scanned`. Nenhum arquivo entra na conversa.
2. O Analista lê os scripts e a configuração em escopo e escreve `migration-diagnosis.json`: revisão da origem, inventário de comportamentos, `excluded_content` (com motivo), cenários de referência, cobertura da rota e bloqueios.
3. `ge-ms handoff` / `ge-ms advance --phase diagnosis`: o contrato exige ambiente aprovado, inventário, cenários e todo original coberto ou excluído com motivo.

### 7.3 Planejamento (`*plan`, Planejador; `*review` e `*approve`, Orquestrador)

1. O Planejador usa a receita da rota e a orientação do perfil e escreve `migration-plan.json`. Sem receita para a rota (origem desconhecida), ele preenche `route-mapping.md` a partir do template e o referencia no plano como `route_mapping` com o SHA-256; a revisão do plano mostra o mapeamento, e aprovar o plano aprova o mapeamento. O plano tem:
   - `units` com `depends_on`, `paths` e `technical_checks`;
   - `playable_validation_unit`, a primeira fase jogável do jogo original, com checagem jogável que usa o smoke (`"uses": "<id>"`) quando a engine roda sem janela;
   - `final_validation_unit`, que depende de todas e tem exatamente um build e um teste, por `uses`;
   - `content_mappings`: cada item do inventário em escopo com `copy`, `import` ou `adapt` e o destino;
   - `criteria` de equivalência, pelo menos um obrigatório;
   - `strategy` e `limitations`.
2. `ge-ms plan review` mostra o plano e o digest SHA-256; o Orquestrador apresenta no chat.
3. O desenvolvedor responde explicitamente (por exemplo "Aprovo r1"); `ge-ms approve --revision r1 --digest <sha> --actor <desenvolvedor>` grava `plan-approved` com o digest de cada unidade. Editar o plano depois exige nova revisão. Substituições e exclusões de conteúdo pedem `--accept-content-exceptions`.
4. `ge-ms advance --phase planning`.

### 7.4 Implementação (`*implement`, líder da engine)

```mermaid
sequenceDiagram
  participant O as Orquestrador
  participant L as Líder da engine
  participant G as CLI ge-ms
  participant D as Desenvolvedor
  O->>G: ge-ms next
  O->>L: unidade pronta, revisão, caminhos
  L->>G: ge-ms attempt start --unit U
  L->>G: ge-ms assets transfer
  L->>L: porta o código com anotações src:
  L->>G: ge-ms check quick (até zerar erros)
  opt unidade jogável
    L->>G: ge-ms attempt run --check smoke
  end
  L->>G: ge-ms attempt finish
  Note over G: recusa se quick falha, se há mídia nova<br/>ou se o smoke é de arquivos antigos
  O->>G: ge-ms next (unidade final)
  O->>D: comandos de build e teste
  D-->>O: aprova
  O->>G: ge-ms attempt approve-validation
  L->>G: ge-ms attempt run --check build / test
  L->>G: ge-ms attempt finish
```

Por unidade:

1. `ge-ms attempt start --unit <id> --actor <líder>` registra a tentativa e os arquivos planejados **antes** de qualquer edição.
2. `ge-ms assets transfer` copia os originais mapeados byte a byte (`copy` e `import` do mesmo formato), escreve os `.meta` do Unity com GUID estável e prepara `unreal-import.py` para o Unreal. Mapeamentos `adapt` ficam com o líder.
3. O líder porta scripts e cenas pela receita e anota cada função ou evento portado com a origem (`src: objects/obj_snake/Step_0.gml`).
4. `ge-ms check quick` roda as checagens estáticas da engine nos arquivos da tentativa (referências `res://`, registros `.yy`/`.yyp` e `eventList`, `.meta` e GUIDs, módulos do `.uproject`, JSON) e os comandos `quick` do ambiente, com cache por conteúdo.
5. Nas engines que mantêm um registro de projeto, `ge-ms project register` registra o que é novo. Hoje só o GameMaker tem: recursos no `.yyp` e eventos na `eventList`, copiando uma entrada que o projeto já tem. Nas outras engines o comando informa que não há o que registrar.
6. Na unidade jogável, `ge-ms attempt run <id> --check <smoke>` roda o smoke sem aprovação, até `smoke_budget` vezes.
7. O líder escreve `attempts/<id>.json` e roda `ge-ms attempt finish <id>`. O CLI recusa a unidade se a checagem rápida falha, se há mídia nova (nem original, nem do template) ou se o smoke não cobre os arquivos atuais.

Na unidade final:

1. `ge-ms attempt review-validation <id>` mostra os comandos resolvidos de build e teste e o digest da aprovação.
2. O desenvolvedor aprova no chat; `ge-ms attempt approve-validation <id> --digest <sha>` vincula a aprovação à tentativa, ao plano e aos hashes do candidato.
3. `ge-ms attempt run <id> --check <build>` e depois `--check <test>`; cada execução registra resultado, classe da falha, assinatura e resumo do log (`technical-checks/`).
4. `ge-ms attempt finish <id>`.

**Quando algo falha:**

| Situação | O que o GE-MS faz | Saída |
| --- | --- | --- |
| Falha de classe `environment` (executável ausente, template, SDK) | Fecha a tentativa com `environment_block` e recusa replanejamento | Corrigir a máquina ou o registro, `ge-ms env check`, nova tentativa; o plano continua aprovado |
| Falha `import`, `compile` ou `test` | O líder decide `autofix` (corrige na unidade) ou `replan` | Nova tentativa, ou pedido de replanejamento |
| Mesma assinatura depois de uma correção (ou de um `ge-ms env check` aprovado, numa falha de ambiente), ou 3 tentativas sem sucesso | `repair_block` | O desenvolvedor autoriza (`ge-ms attempt allow-retry`) ou replaneja |
| Plano errado | `ge-ms replan --reason` volta ao planejamento (ou ao diagnóstico, se as entradas mudaram) | Unidades com definição e origem inalteradas mantêm as tentativas aprovadas (`carried_units`); mudança em script ou configuração da origem refaz todas, e em um asset, as que o mapeiam e as que dependem delas; acima de `max_replans` exige `--override-budget` |
| Critério obrigatório reprovado na verificação | `ge-ms verification submit` abre um pedido de replanejamento com as notas do Verificador | Com o acordo do desenvolvedor, `ge-ms replan`; o Planejador lê o parecer e escreve uma nova revisão. O CLI recusa a que mantém todas as unidades e o critério reprovado como estavam |
| Sessão interrompida | `ge-ms resume` mostra a tentativa aberta e os arquivos alterados | Continuar, ou `ge-ms attempt abandon <id> --reason` (com `--reconciled` depois de revisar arquivos parciais) |

Ao fim, `ge-ms advance --phase implementation` exige todas as unidades aprovadas e grava `content_report` (com o ARR) e `coverage_report`.

### 7.5 Verificação (`*verify`, Verificador)

1. O Verificador, um papel separado do implementador, avalia cada critério no candidato atual, reaproveitando evidência compatível, e escreve `migration-verification.json` com resultado, evidência e notas por critério.
2. `ge-ms evidence bundle <id>` indexa os arquivos de uma execução para vários critérios.
3. `ge-ms verification submit --actor ge-ms-equivalence-verifier` registra o relatório para o candidato exato. Um critério obrigatório reprovado abre o pedido de replanejamento (§7.4); um inconclusivo continua com o Verificador.
4. `ge-ms advance --phase verification` → `complete`.

## 8. Arquivos em `_ge-ms-output/`

| Arquivo | Quem escreve | Conteúdo |
| --- | --- | --- |
| `migration-setup.json` | Orquestrador | Origem, engines, versões, plataforma, perfil |
| `migration-environment.json` | Orquestrador | Ferramentas e checagens desta máquina |
| `environment-checks/` | CLI | Logs de `ge-ms env check` |
| `source-description.json` | Analista | Descrição de uma engine de origem sem adaptador: linguagens, padrões de conteúdo e de referência |
| `source-inventory.json` | CLI | Hashes, conteúdo autoral e referências da origem |
| `route-mapping.md` | Planejador | Mapeamento de uma rota sem receita, aprovado com o plano |
| `migration-diagnosis.json` | Analista | Comportamentos, exclusões, cenários, cobertura, bloqueios |
| `migration-plan.json` | Planejador | Unidades, checagens, mapeamento de conteúdo, critérios |
| `attempts/<id>.json` | Líder | Resultado da tentativa e checagens técnicas |
| `technical-checks/` | CLI | Logs de smoke, build e teste |
| `quick-checks/cache.json` | CLI | Cache das checagens rápidas |
| `unreal-import.py` | CLI | Importação dos assets no editor do Unreal |
| `content-report.json` | CLI | Mídia nova, vínculo de cada original, ARR |
| `coverage-report.json` | CLI | Símbolos da origem com e sem anotação `src:` |
| `migration-verification.json` | Verificador | Resultado por critério |
| `evidence-runs/` | CLI | Pacotes de evidência reutilizáveis |
| `metrics/` | CLI | Uso de tokens por fase e por tentativa; só existe depois de `ge-ms usage track` ou `usage import` |

## 9. Comandos

### 9.1 Comandos dos agentes (no assistente)

| Comando | Papel | O que faz |
| --- | --- | --- |
| `*next` | Orquestrador | Roda `ge-ms next` e despacha a próxima ação |
| `*init` | Orquestrador | Setup, registro de ambiente e `ge-ms env check` |
| `*diagnose` | Analista de Origem | Inventário e diagnóstico |
| `*plan` | Planejador | Plano versionado |
| `*review` / `*approve` | Orquestrador | Mostra o plano no chat / grava a aprovação explícita |
| `*implement` | Líder da engine | Uma unidade por tentativa |
| `*review-validation` / `*approve-validation` | Orquestrador | Build e teste finais para aprovação |
| `*verify` | Verificador | Relatório de equivalência |
| `*handoff`, `*status`, `*resume` | Orquestrador | Transição, situação e retomada |
| `*consult` | Consultor ou Especialista de Engine | Pergunta delimitada sobre a engine |

### 9.2 CLI (`ge-ms`, na raiz do destino)

| Grupo | Comando | Efeito |
| --- | --- | --- |
| Instalação | `install`, `reinstall` | §4 |
| Situação | `next` | Próxima ação, papel, capacidade e comandos |
| | `status [--full]` | Fase, candidato, tentativas, bloqueios (compacto por padrão) |
| | `history [--phase]` | Eventos registrados |
| | `validate`, `handoff [--format json]` | Contrato atual / prévia da transição |
| | `advance --actor --phase` | Aplica o contrato e grava a transição |
| Ambiente | `env check`, `env show` | Checagem do registro de ambiente / último resultado |
| Origem e conteúdo | `source scan` | Inventário da origem |
| | `assets transfer --actor` | Cópia dos originais da tentativa aberta |
| | `project register` | Registro de recursos novos, nas engines com registro de projeto (GameMaker: `.yyp` e `eventList`) |
| Checagens | `check quick [arquivos]` | Estáticas + comandos quick |
| | `check content` | Mídia nova e uso dos originais |
| | `check coverage` | Cobertura de anotações `src:` |
| Plano | `plan review [--format json]` | Plano e digest para revisão |
| | `approve --revision --digest --actor` | Aprovação do conteúdo revisado |
| | `replan --reason --actor [--override-budget]` | Volta ao planejamento ou ao diagnóstico |
| Tentativas | `attempt start --unit --actor` | Abre a tentativa |
| | `attempt finish <id> --actor` | Registra o resultado |
| | `attempt review-validation <id>` / `approve-validation <id>` | Build e teste finais |
| | `attempt run <id> --check <id> --actor` | Executa smoke, build ou teste |
| | `attempt allow-retry --reason --actor` | Libera um bloqueio de reparo |
| | `attempt abandon <id> --reason [--reconciled]` | Fecha uma tentativa incompleta |
| | `resume` | Tentativa aberta e arquivos alterados |
| Verificação | `verification submit --actor` | Registra o relatório do Verificador |
| | `evidence bundle <id>` | Pacote de evidência |
| Tokens (opcional) | `usage track [--assistant]`, `usage import <arquivo> [--source]`, `usage report` | Tokens por fase e tentativa, com subagentes, lidos pelo leitor do assistente (Codex e Claude Code) |

## 10. Módulos e funções principais

| Módulo | Responsabilidade | Funções e classes |
| --- | --- | --- |
| `cli/commands/ge-ms-migration.js` | Liga cada comando a um método de `Migration` e formata a saída | definição dos comandos com `commander` |
| `migration/migration.js` | Todos os comandos de migração | `Migration.load`, `status`, `next`, `checkEnvironment`, `scanSource`, `transferAssets`, `registerProject`, `quickCheck`, `contentCheck`, `coverageCheck`, `reviewPlan`, `approve`, `replan`, `start`, `reviewValidation`, `approveValidation`, `runCheck` (com `runSmoke` e `executeRun`), `finish`, `submitVerification`, `resume`, `abandon`, `allowRetry`, `advance`, `handoff`, `validate` |
| `migration/migration-contracts.js` | Contratos e regras dos registros | `MigrationContracts.check`, `diagnosis`, `plan`, `implementation`, `verification`, `contentReport`, `coverageReport`; `handoffs`, `unitDigests`, `passedAttempts`, `unitScope` |
| `migration/migration-state.js` | Histórico de eventos | `MigrationState.current`, `history`, `initialize`, `commit` |
| `migration/migration-artifacts.js` | Leitura e validação dos registros | `read`, `verifySource`, `verifyContent`, `fingerprints`, `evidence` |
| `migration/next-action.js` | Próxima ação | `nextAction(facts)` |
| `migration/plan-review.js` | Plano para revisão | `renderPlanReview` |
| `migration/evidence-runs.js` | Pacotes de evidência | `bundleEvidence` |
| `checks/environment.js` | Ambiente | `resolveCheck`, `locateExecutable`, `checkEnvironment` |
| `checks/technical-checks.js` | Execução de comandos | `executeTechnicalCheck`, `spawnPlan` (`.cmd`/`.bat` pelo shell no Windows) |
| `checks/failure-classes.js` | Classificação | `classifyFailure`, `reasonSignature`, `outputLines` |
| `engine-adapters.js` | Adaptadores de engine | `engineAdapter(id)`, `engineAdapters`, `genericAdapter`, `detectEngines`, `projectSkip` |
| `engine-profiles.js` | Perfis de engine | `supportedEngines`, `loadEngineProfile` |
| `engine-profiles/<engine>/adapter.js` | O que muda por engine | `id`, `name`, `detect`, `generatedFolders`, `gitignore`, `contentKind`, `references`, `staticChecks`, `failureSignatures`, `afterCopy`, `nativeImport`, `register`, `eventScript`, `prepareEnvironment` (cada engine implementa o que precisa) |
| `checks/static-checks.js` | Checagens sem engine | `staticChecks(engine, raiz, arquivos)`: JSON + checagens do adaptador |
| `checks/quick-checks.js` | Checagem rápida | `runQuickChecks` com cache |
| `content/content.js` | Conteúdo original | `scanSource`, `transferContent`, `destinationMedia`, `contentReport`, `contentSummary` |
| `content/coverage.js` | Cobertura de símbolos | `sourceSymbols`, `destinationAnnotations`, `coverageReport` |
| `content/languages.js` | Linguagens de script | `languages`, `languageOf`, `isScript` |
| `content/source-description.js` | Origem sem adaptador | `describedAdapter` |
| `engine-profiles/gamemaker-2026/project-records.js` | Registros do GameMaker | `parseLenientJson`, `objectEvents`, `eventFileName`, `registerProject` |
| `installer.js` | Instalação | `GemsInstaller.install` e etapas (§4) |
| `tools/installer/lib/agent-compiler.js` | YAML → Markdown | `AgentCompiler.compile`, `generateMarkdown` |
| `assistants.js` | Integrações com assistentes | `assistants`, `assistant(id)`, `usageReaders` |
| `assistants/codex-usage.js` | Tokens do Codex | `codexUsage`: `currentSession`, `findSessionLogs`, `childSessions`, `readSamples`, `collect` |
| `assistants/claude-usage.js` | Tokens do Claude Code | `claudeUsage`: `currentSession`, `findSessionLogs`, `readSamples` (com subagentes), `collect` |
| `usage/token-usage.js`, `usage/automatic-usage.js` | Registros e relatórios de tokens | `importUsage`, `trackUsage`, `autoTrackUsage`, `migrationUsageReport`, `checkpointUsage` |
| `usage/session-logs.js`, `usage/usage-counters.js` | Leitura dos logs de sessão e contas com os contadores | `readLogEvents`, `parseWindow`, `retrospectiveUsage`; `readCounters`, `totalUsage`, `delta` |
| `shared/project-files.js` | Arquivos e hashes, para o núcleo e os adaptadores | `listFiles`, `fileDigest`, `inside`, `globToRegExp` |
| `shared/output-records.js` | Registros publicados uma única vez | `recordDirectory`, `publishRecord` |
| `tools/installer/lib/ide-config.js` | Escrita da integração | `installIdeConfig`, `ideChoices` |
| `tools/validator/validator.js` | Schemas | `getValidator` |

## 11. Pirâmide de validação

| Nível | Quando | O que roda | Aprovação |
| --- | --- | --- | --- |
| Ambiente | Configuração e diagnóstico | `ge-ms env check`: executáveis, versões, preflights | Nenhuma |
| Rápida | Depois de cada edição e dentro de `attempt finish` | Checagens estáticas + comandos `quick`, com cache | Nenhuma |
| Smoke | Unidade jogável | Comando `smoke` por `attempt run`, até `smoke_budget` | Nenhuma |
| Build e teste | Unidade final | Comandos `build` e `test` por `attempt run` | Desenvolvedor |

## 12. Pesquisa

`research/` serve só para avaliar o GE-MS: não faz parte do pacote npm e nenhuma migração depende dele. O [harness](../research/harness/README.md) instala uma versão do GE-MS, roda a migração com um agente (Codex, Claude Code ou o agente roteirizado) e um desenvolvedor roteirizado, e mede tokens, turnos, replanejamentos, conteúdo e concordância com o oráculo de estado, de fora do GE-MS. `schedule`, `campaign`, `analyze`, `failures`, `kappa` e `oracle` implementam o [protocolo experimental](../research/protocolo-experimental.md).

## 13. Limites atuais

- Nenhuma rota foi validada com as engines instaladas: os quatro perfis estão em L3, experimental.
- Os pacotes de conhecimento foram escritos sem as engines instaladas; nomes de campos, mensagens de erro e comandos precisam ser conferidos na primeira migração de cada rota.
- Uma origem desconhecida é tão confiável quanto a sua descrição: o CLI confere que ela é válida, que não mudou depois da varredura e que cada extensão declarada existe na origem, mas não que os padrões de conteúdo e de referência estão completos. Um vínculo que a descrição não declara, ou um caminho montado em tempo de execução (`"coin_" + frame + ".png"`), aparece como original sem uso, e o mapeamento da rota só é conferido pela leitura do desenvolvedor na aprovação do plano.
- Os consultores por engine ainda não são procedimentos e não estão no modelo de cinco papéis.
- As capacidades dos papéis seguem a proposta da análise e precisam ser conferidas com o diagrama Prometheus (R0.1).
- O efeito das Fases 4 e 5 sobre qualidade e custo só pode ser medido com execuções com LLM.
