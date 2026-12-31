# GE-MS — conformidade com a modelagem, fluxo do código, causas-raiz e roadmap

> **Base analisada:** commit `0809196` (branch `token-usage`), 04/12/2026. **Linha de base do gdks:** commit `aacb139` (último antes do fork `ba7111f`).
> **Natureza:** análise estática do código, mineração do histórico git e métricas de composição dos prompts. Os logs das execuções (v1, v2 e a migração para Godot) não estavam disponíveis. Por isso cada afirmação traz um nível de evidência.

**Níveis de evidência**

- **[C]** confirmado no código, com referência a arquivo e linha;
- **[M]** medido no repositório (scripts no Apêndice A);
- **[H]** hipótese plausível, a confirmar com os logs das execuções.

## Sumário executivo

1. **Conformidade com o modelo.** A espinha dorsal confere: 4 fases, 5 papéis mais o desenvolvedor, artefatos de dados e transições controladas por contrato. Os desvios estão no projeto detalhado: as capacidades viraram 1 ou 2 ações em prosa por agente, não existe camada de protocolos e percepts, e não há invalidação seletiva. A conferência elemento a elemento ficou pendente porque a imagem (2000×1128 px) não permite ler os rótulos (§2).
2. **O GE-MS nunca usou os agentes de engine do gdks.** De `ba7111f` até `c958b68`, o instalador copiava apenas os módulos `core` e `migration`, com 5 agentes genéricos [C]. Em `c958b68`, os 13 especialistas de engine foram recriados com ~180 palavras cada, contra ~540 no gdks [M]. As execuções v1 e v2, descritas no documento de desvios criado nesse mesmo commit, rodaram portanto sem nenhum especialista de engine [C/H].
3. **O loop de replanejamento é estrutural.** Os comandos de build e teste fazem parte do plano aprovado e assinado por SHA-256. Corrigir um problema de ambiente (caminho do executável, templates de exportação, interpretador de `.bat`) muda o hash do plano, e a única saída é `ge-ms replan`, que **descarta todas as tentativas aprovadas** e obriga a reimplementar todas as unidades [C].
4. **A proibição de builds removeu o sinal de feedback, não o custo.** O custo da v1 vinha da frequência das execuções e da leitura de logs extensos. A correção eliminou toda validação até a unidade final, uma integração "big bang". Os erros de ambiente passaram a surgir só no fim, onde o protocolo os trata como falha de plano [C/H].
5. **A política de assets verifica presença, não uso.** O CLI confere o hash ou a presença dos arquivos mapeados, mas não verifica se as cenas os referenciam nem detecta assets novos ou desenho procedural [C]. Não existe ferramenta determinística de transferência, e o agente precisa "portar" binários sem poder abrir a engine [C].
6. **Os prompts cresceram em governança, não em conhecimento técnico.** Palavras de prompt: 1.713 → 11.024. Termos de restrição: 22 → 129. Pontos de erro (`throw`) no núcleo do workflow: 55 → 126 [M]. Nos 9 arquivos centrais (Orquestrador, 4 papéis e 4 workflows), 59 % das frases tratam de processo e CLI, e 5 % tratam de técnica de migração [M].
7. **O suporte a GameMaker está no nível "declarado".** Há perfil e 4 agentes curtos, mas não há receita de rota, conhecimento do formato `.yyp`/`.yy`, adaptador de build (Igor) nem execução de referência [C].
8. **Meta-causa: correção por restrição.** Cada falha observada gerou uma regra em prosa e um bloqueio no CLI, sem acrescentar a capacidade (ferramenta ou conhecimento) que tornaria fácil a ação correta. Um agente bloqueado gasta tokens em tentativa e erro contra mensagens de erro.

**Proposta:** manter o modelo Prometheus como contrato de papéis e mover para **adaptadores de engine executáveis** tudo o que é determinístico: sondagem de ambiente, inventário da origem, transferência de assets, checagens rápidas e classificação de falhas. Os agentes passam a ser **procedimentos operacionais (SOPs) com capacidades rastreáveis ao diagrama**, e o conhecimento de engine é carregado sob demanda (§6). O roadmap começa por uma linha de base experimental e pela quebra do laço de replanejamento (§7).

## 1. Fontes e método

| Fonte | Uso |
| --- | --- |
| Código em `0809196` | Fluxo, contratos e bloqueios (análise estática). |
| Histórico git, 25 commits | Evolução gdks `aacb139` → fork `ba7111f` → `f9334ed`. |
| [Desvios da modelagem](prometheus-implementation-deviations.md) | Desvios já reconhecidos pelo autor. |
| Imagem do quadro Whimsical | Somente leitura estrutural (§2.1). |
| Logs das execuções v1, v2 e Godot | **Indisponíveis.** Necessários para confirmar as hipóteses [H]. |

As métricas de composição usam um classificador por palavras-chave. Cada frase dos prompts é marcada como *governança* (CLI, aprovação, hash, tentativa, handoff etc.) ou *domínio* (cena, script, sprite, input, física etc.). É um indicador exploratório e reproduzível. Na dissertação, recomenda-se codificação qualitativa por dois codificadores, com κ de Cohen (§8).

As falhas foram mapeadas na taxonomia MAST de falhas em sistemas multiagente (Cemri et al., 2025), que tem três categorias: FC1, especificação e projeto do sistema; FC2, desalinhamento entre agentes; FC3, verificação e término.

## 2. Conformidade com a modelagem Prometheus

### 2.1 O que a imagem permite ler

A imagem tem 2000×1128 px para um quadro muito grande, e os textos ficam com 2 a 4 px de altura. Dá para identificar a estrutura e a notação Prometheus da legenda (percept, action, agent, protocol, data, message, message with reply), mas não os rótulos.

- **Topo:** sequência vertical de 4 fases, com uma figura de referência ao lado.
- **Faixa central:** à esquerda, diagrama de interação com 6 linhas de vida (1 ator e 5 agentes). No centro, a visão geral do sistema com anotações. À direita, um agrupamento de dados (cilindros amarelos) e uma visão geral de agente com percepts (nuvens) e decisões (losangos).
- **Faixa inferior:** cerca de 10 cenários numerados em forma de diagrama de atividade, descritores textuais dos agentes, 5 descritores com borda laranja e dois contêineres de capacidades, um com 5 e outro com 3 subcomponentes.

### 2.2 Matriz de rastreabilidade estrutural

| Artefato Prometheus | Implementação no GE-MS | Situação |
| --- | --- | --- |
| Fases e objetivos | `diagnosis → planning → implementation → verification → complete` em [`handoffs`](../src/ge-ms/migration-contracts.js#L3) | Conforme |
| Tipos de agente (5 mais o ator) | Orquestrador, Analista, Planejador, Especialista e Verificador. Os 17 especialistas de engine são subpapéis do Especialista de Destino | Conforme, com extensão |
| Dados | `migration-*.json`, `attempts/<id>.json` e o histórico em `_ge-ms/_state/history/` | Conforme |
| Diagrama de interação e protocolos | Não há camada de mensagens. A comunicação usa a delegação da IDE e arquivos. O CLI só registra eventos | Desvio já documentado |
| Percepts e ações | Comandos do CLI e suas saídas. Não há tipos de evento, por exemplo "falha de ambiente" | Parcial |
| Cenários (~10) | 4 workflows com 3 ou 4 passos. Nenhum código lê `steps`: o processo real está em prosa [C] | Parcial |
| Capacidades (projeto detalhado) | 1 ou 2 ações em prosa por agente. O Verificador, o Analista e o Planejador têm 1 ação cada | Desvio: o diagrama mostra contêineres com 5 e 3 capacidades |
| Autocorreção e replanejamento | `failure.action` e `repair_block` | Parcial: erros de ambiente seguem a rota de falha de plano (§5.2) |
| Checkpoint e invalidação seletiva | `ge-ms replan` descarta todas as tentativas [C] | Desvio reconhecido |
| Integridade da origem | Checagem de caminhos, sem snapshot | Parcial, reconhecido |

### 2.3 O que falta para concluir a conferência

Preciso de uma destas fontes: o quadro exportado em PDF ou SVG, PNGs por região a 3× ou 4×, ou o arquivo `modelagem-prometheus-migracao.md` citado na tabela de desvios. Com ela, a matriz ganha uma linha por elemento rotulado (cada cenário, protocolo, percept e capacidade), com o arquivo e a ação correspondentes. Essa matriz é o instrumento de conformidade adequado para a dissertação, e o roadmap a usa como critério de aceite (R0.1).

## 3. Fluxo do código

Esta seção descreve o código no commit `0809196`, que é o objeto da análise. O fluxo atual, depois das Fases 1 a 6, está em [Arquitetura e fluxo completo](arquitetura-e-fluxo.md).

### 3.1 Componentes

```mermaid
flowchart LR
  Dev([Desenvolvedor]) <--> IDE["IDE ou assistente<br/>Codex, Claude Code, Cursor..."]
  IDE --> Orq["Orquestrador<br/>ge-ms-orchestrator.md"]
  Orq -->|delegação| Papeis["Analista · Planejador<br/>Especialistas · Verificador"]
  Orq -. lê .-> Prosa["Prosa<br/>workflows/*/instructions.md<br/>templates · perfis de engine"]
  Papeis -. lê .-> Prosa
  Papeis -->|escrevem JSON| Out["_ge-ms-output/<br/>setup · diagnosis · plan<br/>attempts · verification"]
  Orq -->|comandos| CLI["ge-ms CLI<br/>migration.js<br/>migration-contracts.js"]
  Papeis -->|attempt start, run, finish<br/>verification submit| CLI
  CLI -->|schema e hashes| Out
  CLI -->|eventos imutáveis| Hist["_ge-ms/_state/history/"]
  CLI -->|spawn só na unidade final| Engine["Executáveis da engine"]
```

Três mecanismos de controle coexistem:

1. **Controle rígido (CLI).** São 126 pontos de erro (`throw`) nos módulos do workflow (`migration*.js`, estado e evidências), de 149 em `src/ge-ms/` [M]. Elas validam o schema dos artefatos, os hashes, a ordem das fases, as dependências entre unidades, a identidade do ator e o calendário de checagens.
2. **Controle brando (prosa).** Agentes compilados de YAML para Markdown pelo [`AgentCompiler`](../tools/installer/lib/agent-compiler.js#L48), `instructions.md` de cada workflow, templates e o bloco gerenciado em `AGENTS.md` ou `CLAUDE.md`.
3. **Delegação.** A IDE decide como instanciar cada papel. O CLI só confere o nome declarado em `--actor`.

Os arquivos `workflow.yaml` são documentação: nenhum código lê `steps` [C]. O processo executado é o que está na prosa e nos bloqueios do CLI.

### 3.2 Instalação (`ge-ms install`)

1. [`ge-ms-install.js`](../src/cli/commands/ge-ms-install.js#L17) detecta a engine de destino por marcador (`.uproject`, `project.godot`, `ProjectSettings/ProjectVersion.txt` ou `.yyp`) e pergunta a IDE e o perfil de validação.
2. [`GemsInstaller.install()`](../src/ge-ms/installer.js#L60) copia os módulos `core` e `migration`, grava todos os perfis em `_ge-ms/migration/engine-profiles/` e copia apenas os especialistas da engine de destino.
3. O instalador compila os agentes, grava `project-config.yaml` com `execution_policy: separated-roles` ([installer.js:119](../src/ge-ms/installer.js#L119)), gera o `.gitignore` e cria o evento 1 do histórico na fase `diagnosis`.
4. [`installIdeConfig`](../tools/installer/lib/ide-config.js#L22) grava as instruções da IDE e um registro por agente com o escopo do papel. O Orquestrador recebe a regra de nunca editar, compilar ou testar ([ide-config.js:68](../tools/installer/lib/ide-config.js#L68)).

### 3.3 Máquina de estados

```mermaid
stateDiagram-v2
  [*] --> diagnosis: ge-ms install
  diagnosis --> planning: advance com contrato do diagnóstico
  planning --> implementation: approve com hash revisado e advance
  implementation --> verification: advance com todas as unidades aprovadas
  verification --> complete: verification submit e advance
  planning --> diagnosis: replan com entradas alteradas
  implementation --> planning: replan descarta tentativas
  implementation --> diagnosis: replan com diagnóstico inválido
  verification --> planning: replan
  complete --> [*]
```

| Transição | O que o contrato exige ([migration-contracts.js](../src/ge-ms/migration-contracts.js)) |
| --- | --- |
| diagnosis → planning | Setup válido, origem legível e separada do destino, sem `blockers`, ao menos 1 cenário de referência e `authored_content` declarado. |
| planning → implementation | Diagnóstico inalterado, unidades sem ciclos, unidade jogável e unidade final declaradas, build e teste **apenas** na unidade final, cada conteúdo autoral mapeado para um critério obrigatório e aprovação do hash exato. |
| implementation → verification | Tentativa aprovada e atual para cada unidade, arquivos do candidato inalterados e evidências íntegras. |
| verification → complete | Relatório do Verificador submetido para o candidato exato, resultado para todo critério, obrigatórios aprovados e evidência para cada aprovado. |

O estado é *event-sourced*: cada mudança grava `_ge-ms/_state/history/NNNNNNNNNNNN.json` com o snapshot completo, e a concorrência é controlada por `link()` com `EEXIST` ([migration-state.js:52](../src/ge-ms/migration-state.js#L52)).

### 3.4 Implementação e validação final

```mermaid
sequenceDiagram
  autonumber
  actor Dev as Desenvolvedor
  participant O as Orquestrador
  participant E as Especialista (lead da engine)
  participant C as ge-ms CLI
  participant G as Engine
  O->>E: unidade aprovada, revisão e caminhos
  E->>C: attempt start --unit U
  C-->>E: attempt_id e fingerprints dos arquivos
  E->>E: edita arquivos, sem build nem teste
  E->>C: attempt finish com attempts/id.json
  Note over C: a unidade jogável exige um arquivo de evidência<br/>da observação, mas proíbe comando executável
  O->>E: unidade final (delivery)
  E->>C: attempt start --unit delivery
  O->>C: attempt review-validation
  O->>Dev: comandos de build e teste com hash
  Dev-->>O: "Aprovo build e testes"
  O->>C: attempt approve-validation --digest
  E->>C: attempt run --check build
  C->>G: spawn do comando gravado no plano aprovado
  G-->>C: código de saída e log em arquivo
  alt build ou teste falhou
    E->>C: attempt finish failed com autofix ou replan
    Note over C: EPERM ou EACCES no lançamento criam repair_block imediato<br/>3 falhas na mesma unidade criam repair_block
  else passou
    E->>C: attempt run --check test e attempt finish passed
    O->>C: advance --phase implementation
  end
```

## 4. Evolução do projeto

| Commit | Arquivos de prompt | Palavras | Termos de restrição | Agentes | Palavras por agente de engine | Linhas JS do CLI | Bloqueios (`throw`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| gdks `aacb139`, só agentes de engine | 13 | 6.968 | — | 13 | **536** | — | — |
| `2d2f52e` agentes iniciais | 5 | 1.713 | 22 | 5 | — | 0 | 0 |
| `6c922ae` workflow inicial | 18 | 2.777 | 30 | 5 | — | 577 | 55 |
| `95044f7` limpeza | 22 | 4.158 | 50 | 5 | — | 798 | 58 |
| `9f7f9f0` tokens e perfis | 23 | 5.063 | 64 | 5 | — | 1.407 | 91 |
| `c958b68` regras de build e teste | 37 | 8.455 | 84 | 18 | **177** | 1.629 | 120 |
| `df82906` validação final | 37 | 8.894 | 99 | 18 | 177 | 1.669 | 123 |
| `32e3b69` GameMaker | 42 | 10.007 | 104 | 22 | 178 | 1.693 | 125 |
| `f9334ed` HEAD funcional | 42 | 11.024 | 129 | 22 | 195 | 1.903 | 149 |

**Composição dos prompts no HEAD [M]**

| Conjunto | Frases | Governança | Domínio | Ambos | Outras |
| --- | ---: | ---: | ---: | ---: | ---: |
| Núcleo: Orquestrador, 4 papéis e 4 `instructions.md` | 332 | **59 %** | **5 %** | 2 % | 34 % |
| 17 agentes de engine do GE-MS | 226 | 12 % | 55 % | 8 % | 25 % |
| 13 agentes de engine do gdks | 121 | 2 % | 55 % | 16 % | 26 % |

Os agentes do gdks têm muitos blocos de código e tabelas que o classificador não divide em frases, então a contagem subestima o conteúdo técnico deles.

**Leitura dos dados**

- O commit `c958b68` alterou 100 arquivos (+1.091/−5.079): mudou o calendário de validação, apagou os agentes do gdks e criou os especialistas novos, tudo junto. Para a pesquisa, isso é um **confundimento**: não é possível atribuir o efeito observado depois dele a uma mudança específica.
- A coluna de bloqueios conta todos os `throw` de `src/ge-ms/`. Só nos módulos do workflow, os pontos de erro passaram de 55 para 126, mais que o dobro. Cada um é mais um estado em que o agente pode ficar preso tentando satisfazer uma mensagem de erro.

## 5. Causas-raiz

### 5.1 P1a — custo excessivo na v1

| Causa | Evidência |
| --- | --- |
| Build e checagens por unidade e por iteração, executados na sessão principal | A primeira versão das instruções pedia para "run the planned technical checks" em cada unidade e aplicar as mudanças na sessão principal (`6c922ae`). A tabela de desvios registra edições de C++ e builds no chat principal nas execuções v1 e v2 [C]. |
| Logs extensos lidos pelo agente | O build do Unreal produz logs longos, e as instruções mandam inspecionar o log bruto em volta da falha [H]. |
| Contexto da sessão principal crescendo a cada turno | Sem isolamento por subagente, cada turno reenvia o histórico acumulado [H]. |

A correção (`c958b68` e seguintes) eliminou a validação intermediária. O custo vinha da **frequência e da verbosidade** do feedback, não da existência dele. A literatura aponta o caminho oposto: a interface agente-computador do SWE-agent roda um linter a cada edição e devolve um resumo curto, e isso melhora o desempenho (Yang et al., 2024). Autocorreção sem feedback externo também não melhora o resultado (Huang et al., 2024).

### 5.2 P1b — erros de ambiente que viram laço de replanejamento

| ID | Causa-raiz | Evidência |
| --- | --- | --- |
| RC-1 | **O ambiente faz parte do plano.** O comando exato de build e teste é escrito na fase de planejamento e entra no hash aprovado. O CLI executa `check.command` a partir do plano aprovado. | [migration.js:298](../src/ge-ms/migration.js#L298), [migration-contracts.js:215](../src/ge-ms/migration-contracts.js#L215) [C] |
| RC-2 | **O Planejador precisa acertar caminhos sem sondar o ambiente.** A instrução manda verificar interpretador, executável, caminhos e pré-requisitos de exportação, mas nenhuma ferramenta faz isso, e a execução fica reservada à validação final. | [planning/instructions.md:4](../src/ge-ms/modules/migration/workflows/planning/instructions.md#L4) [C] |
| RC-3 | **Validação só no fim.** Build e teste são permitidos apenas na unidade final, e a observação jogável não pode ter comando. Erros de importação, de toolchain e de sintaxe aparecem todos juntos no fim. | [migration-contracts.js:116-121](../src/ge-ms/migration-contracts.js#L116) [C] |
| RC-4 | **Classificação errada da falha de lançamento.** Só `EPERM` e `EACCES` têm tratamento de ambiente. `ENOENT` (executável não encontrado) e `EINVAL` caem como falha comum. Desde o Node 20.12.2 (CVE-2024-27980), `spawn` de `.bat` ou `.cmd` sem `shell` falha com `EINVAL`, caso do `RunUAT.bat` do Unreal. Como a correção muda o comando, ela exige replanejamento. | [technical-checks.js:10-31](../src/ge-ms/technical-checks.js#L10) [C] |
| RC-5 | **O replanejamento descarta todo o progresso.** `replan` grava `attempts: []`, exige nova revisão com ID diferente e nova aprovação humana, e todas as unidades precisam ser refeitas. O modelo prevê invalidação seletiva. | [migration.js:133](../src/ge-ms/migration.js#L133), [migration.js:166-168](../src/ge-ms/migration.js#L166) [C] |
| RC-6 | **A autocorreção na unidade final é cara.** A unidade final não tem caminhos próprios (template com `paths: []`), então corrigir código reabre as unidades donas dos arquivos, invalida a cadeia de dependências e pede nova aprovação humana de build. Depois de uma falha, a mesma checagem não pode rodar de novo na mesma tentativa. | [migration-contracts.js:84](../src/ge-ms/migration-contracts.js#L84), [migration.js:277-280](../src/ge-ms/migration.js#L277), [plan.json](../src/ge-ms/modules/migration/templates/plan.json) [C] |
| RC-7 | **Bloqueios que se encadeiam.** Uma falha de lançamento cria `repair_block` imediato, e `replan` recusa executar enquanto houver `repair_block`. O agente precisa primeiro de `allow-retry` do desenvolvedor. | [migration.js:36](../src/ge-ms/migration.js#L36), [migration.js:150](../src/ge-ms/migration.js#L150) [C] |
| RC-8 | **Sem detector de laço.** Nada compara a assinatura do erro entre ciclos, e não há orçamento de replanejamentos. | Ausência no código [C] |

```mermaid
flowchart TD
  A["Planejador escreve comandos exatos<br/>sem poder sondar o ambiente"] --> B["Comandos entram no plano<br/>e no hash aprovado"]
  B --> C["Unidades intermediárias passam<br/>sem nenhuma execução"]
  C --> D["Build da unidade final falha por ambiente:<br/>executável, templates, importação, .bat"]
  D --> E{"A correção muda o comando?"}
  E -->|sim| F["Mudar o plano muda o hash:<br/>só resta ge-ms replan"]
  E -->|não| G["Nova tentativa e nova aprovação humana<br/>até 3; depois repair_block"]
  F --> H["replan descarta todas as tentativas<br/>nova revisão e nova aprovação"]
  H --> I["Refazer todas as unidades<br/>relendo o contexto inteiro"]
  I --> D
  G --> D
```

Exemplos plausíveis no destino Godot [H]: export templates ausentes para a versão do editor, exportação antes da primeira importação do projeto (Godot 4.2+ tem `--import`), caminho do executável diferente de `godot` no PATH. Todos são corrigidos com um comando ou uma instalação, mas o protocolo atual os transforma em uma nova revisão do plano.

**Reprodução controlada.** O cenário `env-failure` do [harness](../research/harness/README.md) executa o GE-MS `0809196` com um agente roteirizado, sem modelo, e um plano cujo comando de build aponta um executável inexistente. Uma única falha `ENOENT` gerou 1 replanejamento, refez a unidade jogável já aprovada, exigiu 2 aprovações de plano e 2 aprovações de validação, e elevou os turnos de 11 para 16 em relação ao cenário sem falha. O mecanismo de RC-1, RC-4 e RC-5 fica demonstrado no código real; a magnitude com agentes LLM depende da linha de base (R0.4).

### 5.3 P1c — jogo diferente do original e assets recriados

| ID | Causa-raiz | Evidência |
| --- | --- | --- |
| RC-9 | **Falta uma ferramenta de transferência.** Copiar e registrar assets é uma tarefa determinística, mas está a cargo do LLM. No destino, um asset precisa de metadados próprios (`.import` no Godot, `.meta` com GUID no Unity, `.uasset` importado no Unreal, `.yy` e registro no `.yyp` no GameMaker). Sem poder abrir a engine, o caminho de menor resistência é desenhar formas por código. | Ausência de ferramenta [C]; comportamento [H] |
| RC-10 | **A verificação de conteúdo confere presença, não uso.** `verifyContent` checa o hash em `copy` e só a existência do arquivo em `import` e `adapt`. Não verifica se cenas e scripts referenciam o asset, nem detecta assets novos fora do mapa. | [migration-artifacts.js:107](../src/ge-ms/migration-artifacts.js#L107), [migration-artifacts.js:114-131](../src/ge-ms/migration-artifacts.js#L114) [C] |
| RC-11 | **Reescrita "de memória".** Snake é um jogo canônico. O modelo tende a produzir uma implementação típica do gênero em vez de traduzir a lógica da origem. Não há rastreabilidade símbolo a símbolo entre origem e destino. | [H], ver Pan et al. (2024) sobre erros de tradução de código por LLMs |
| RC-12 | **A observação jogável é inverificável.** A regra exige um arquivo de evidência e proíbe comando executável. Um agente LLM não joga no editor, então a evidência pode ser produzida sem execução real. | [migration-contracts.js:119](../src/ge-ms/migration-contracts.js#L119), [migration.js:350-353](../src/ge-ms/migration.js#L350) [C]; fabricação [H] |
| RC-13 | **O Verificador depende da evidência do implementador.** O teste final é escrito e executado pelo Especialista, e o Verificador avalia esse resultado. Isso reduz a independência prevista no modelo. | [verification/instructions.md](../src/ge-ms/modules/migration/workflows/verification/instructions.md) [C] |

### 5.4 P2 — agentes rasos e estrutura do gdks não aproveitada

| ID | Causa-raiz | Evidência |
| --- | --- | --- |
| RC-14 | **Os agentes de engine do gdks nunca foram instalados pelo GE-MS**, e depois foram apagados e recriados com cerca de um terço do tamanho. | Instalação com `modules: ['migration']` em `6c922ae`; tabela do §4 [C/M] |
| RC-15 | **Faltam SOPs.** Cada papel central tem uma ação em um parágrafo de prosa abstrata, por exemplo "Map source scripts to destination scripts with equivalent responsibilities". O gdks tinha várias ações por agente, templates, checklists, critérios de rejeição e formato de saída. | [Agentes de migração](../src/ge-ms/modules/migration/agents/) [C] |
| RC-16 | **A altitude da prosa está errada.** O texto é detalhista no protocolo (hash, `--retry-launch`, ordem de aprovações) e vago na engenharia (formatos de projeto, mapeamento de APIs, erros comuns). É o par de falhas que o guia de engenharia de contexto da Anthropic descreve: lógica frágil codificada no prompt e orientação de alto nível demais. | Composição: 59 % governança e 5 % domínio no núcleo [M] |
| RC-17 | **Não há conhecimento carregado sob demanda.** Existe uma única receita de rota (`templates/godot-to-unreal.md`, 21 linhas; hoje em [recipes/godot-4-to-unreal-5.md](../src/ge-ms/modules/migration/recipes/godot-4-to-unreal-5.md)) e nenhum catálogo de erros ou referência de formato de projeto por engine. | [templates/](../src/ge-ms/modules/migration/templates/) [C] |
| RC-18 | **Ferramentas com saída verbosa.** As instruções de diagnóstico e planejamento chamam `ge-ms status` sem `--summary`, que imprime o estado completo com fingerprints e evidências de todas as tentativas. | [diagnosis/instructions.md:3](../src/ge-ms/modules/migration/workflows/diagnosis/instructions.md#L3), [planning/instructions.md:3](../src/ge-ms/modules/migration/workflows/planning/instructions.md#L3) [C] |

Restaurar os agentes do gdks como estavam **não resolveria** o problema. Eles geravam documentação e especificações para jogos novos ("Gabi", templates de classe e de prompt). O que vale reaproveitar é a **estrutura**: várias capacidades por agente, templates de saída, checklists, critérios de rejeição e uma pasta de conhecimento por engine (prevista em `engines/_shared/engine-interface.yaml`). O conteúdo precisa ser de migração.

### 5.5 P3 — suporte a GameMaker

| ID | Causa-raiz | Evidência |
| --- | --- | --- |
| RC-19 | O suporte foi criado em um commit, com perfil e 4 agentes curtos, sem receita de rota nem execução de referência. O próprio guia de engines pede uma migração real antes de declarar cobertura. | `32e3b69`; [adding-new-engine.md](adding-new-engine.md) [C] |
| RC-20 | Sem conhecimento do formato do projeto. Arquivos `.yy` não são JSON estrito (há vírgulas finais), o esquema muda entre versões do IDE, cada recurso precisa estar registrado no `.yyp` e eventos ficam em arquivos com nomes convencionados por objeto. Um LLM sem validação produz projetos que o IDE pode recusar. | [H], depende da versão fixada |
| RC-21 | O build depende do Igor e do caminho do runtime, que o Planejador precisa adivinhar (RC-1 e RC-2 agravados). | [Perfil GameMaker](../src/ge-ms/engine-profiles/gamemaker-2026/engine-profile.yaml) [C] |
| RC-22 | A versão "2026 LTS" não está fixada em versões concretas do IDE e do runtime. | [Perfil GameMaker](../src/ge-ms/engine-profiles/gamemaker-2026/engine-profile.yaml) [C] |

### 5.6 Mapeamento na taxonomia MAST

| Categoria MAST | Modo de falha | Causas no GE-MS |
| --- | --- | --- |
| FC1 Especificação e projeto | Desobedecer a especificação da tarefa | RC-9, RC-11 (assets e mecânicas recriados) |
| FC1 | Repetição de passos | RC-5, RC-6 (reimplementar unidades após replan) |
| FC1 | Desconhecer as condições de término | RC-8 (sem detector de laço nem orçamento) |
| FC1 | Especificação de papel insuficiente | RC-14 a RC-17 |
| FC2 Desalinhamento entre agentes | Raciocínio e ação divergentes | RC-1, RC-4 (ambiente tratado como plano) |
| FC3 Verificação e término | Verificação ausente ou incompleta | RC-3, RC-10 |
| FC3 | Verificação incorreta | RC-12, RC-13 |

### 5.7 Meta-causa: correção por restrição

O padrão se repete em todo o histórico. Uma falha observada levou a (a) uma regra a mais em prosa e (b) uma condição de bloqueio a mais no CLI. Nenhuma das duas dá ao agente uma capacidade nova. O agente bloqueado tenta satisfazer a mensagem de erro por tentativa e erro, e o custo se desloca em vez de diminuir: na v1 ia para os builds, agora vai para o replanejamento.

Os guias de construção de agentes recomendam o contrário. Passos previsíveis devem ser workflows determinísticos, e o agente deve ficar onde há julgamento (Anthropic, 2024). As ferramentas devem tornar difícil errar e devolver pouca informação de alto sinal (Anthropic, 2025b). Procedimentos padronizados com saídas estruturadas reduzem a propagação de erros entre agentes (Hong et al., 2024). Sistemas multiagente consomem cerca de 15 vezes mais tokens que um chat, então cada delegação precisa se pagar (Anthropic, 2025c).

## 6. Arquitetura proposta

### 6.1 Princípios

1. **Determinístico onde possível, agente onde necessário.** Sondagem de ambiente, inventário, cópia de assets, checagem de sintaxe e classificação de falhas são código. Tradução de lógica, mapeamento de responsabilidades e julgamento de equivalência são do agente.
2. **Feedback barato, frequente e resumido.** Em vez de proibir validação, cada nível tem custo e orçamento conhecidos, e a ferramenta devolve no máximo ~20 linhas.
3. **Papéis do modelo como contrato.** Cada capacidade do diagrama vira uma capacidade nomeada do agente, com entradas, saídas e critério de conclusão. A matriz do §2.2 passa a ser verificável.
4. **O ambiente não faz parte do plano.** O plano descreve o que migrar. O ambiente descreve como executar. Mudar o ambiente não exige replanejar.
5. **Conhecimento sob demanda.** O agente carrega o pacote da engine e a receita da rota só quando a capacidade exige (divulgação progressiva).

### 6.2 Camadas

```mermaid
flowchart TB
  subgraph L3["Agentes LLM: papéis do modelo Prometheus"]
    O[Orquestrador] --- A[Analista de Origem]
    O --- P[Planejador]
    O --- S["Especialista de Destino<br/>e subespecialistas"]
    O --- V[Verificador de Equivalência]
  end
  subgraph K["Conhecimento sob demanda"]
    KP["Pacote por engine<br/>formato, importação, API, catálogo de erros"]
    RR["Receita por rota<br/>tabelas de mapeamento, armadilhas"]
  end
  subgraph L2["Coordenação: ge-ms CLI"]
    SM["Máquina de estados e contratos"]
    NX["ge-ms next: próxima ação, papel e entradas"]
    RT["Roteamento de falhas e detector de laço"]
    INV["Invalidação seletiva por unidade"]
  end
  subgraph L1["Adaptadores de engine determinísticos"]
    PR["probe: ambiente"]
    SC["scan: inventário e grafo de referências"]
    TR["assets: transferência e metadados"]
    QC["check quick: parse e importação"]
    SR["smoke, build e teste com log resumido"]
    CL["classify: classe e assinatura da falha"]
  end
  L3 -->|comandos com saída compacta| L2
  L2 --> L1
  L3 -. carrega quando precisa .-> K
```

### 6.3 Adaptador de engine

Cada engine implementa a mesma interface. É a versão executável do perfil de engine atual.

**Situação:** as Fases 1 a 5 implementaram estas operações espalhadas pelo núcleo, com comparações de ID de engine em `content.js`, `static-checks.js`, `migration.js` e no instalador, e um módulo próprio do GameMaker. Elas foram reunidas depois em `engine-profiles/<engine>/adapter.js`, junto do perfil e dos agentes ([arquitetura e fluxo, §6.4](arquitetura-e-fluxo.md#64-adaptadores-de-engine)). `probe`, `smoke`, `build` e `test` são comandos do registro de ambiente, orientados pelo perfil; `classify` usa padrões genéricos e as assinaturas de falha de cada adaptador.

| Operação | Entrada | Saída para o agente | Exemplo Godot 4 |
| --- | --- | --- | --- |
| `probe` | config da máquina | `environment.json`: executáveis, versões, templates, SDKs | `godot --version`; templates em `%APPDATA%/Godot/export_templates/<versão>` |
| `scan` | projeto | inventário de scripts, cenas e assets com hash, e grafo de referências | parse de `project.godot`, `.tscn`, `.tres` |
| `assets transfer` | mapa de assets | relatório de cópia e metadados gerados | cópia para `res://`, seguida de `--headless --import` |
| `check quick` | caminhos alterados | até 20 linhas: classe, primeiro erro, contagem | `--headless --check-only --script`, carga do projeto |
| `smoke` | cena e roteiro | estado capturado e resumo | execução headless com timeout e script de captura |
| `build` e `test` | perfil do ambiente | resumo; log completo em arquivo | `--export-release` com o preset aprovado |
| `classify` | log | `{classe, assinatura}` | regex por engine |

### 6.4 Pirâmide de validação

| Nível | Quando | Custo | Quem decide | Orçamento |
| --- | --- | --- | --- | --- |
| −1 Ambiente | Uma vez, no diagnóstico | Segundos | CLI | Bloqueia o avanço até passar |
| 0 Sintaxe e formato | A cada arquivo editado | Segundos | Especialista | Sem limite; saída resumida e cache por fingerprint |
| 1 Carga e importação | Ao fim de cada unidade | Dezenas de segundos | CLI | 1 por unidade, mais as correções |
| 2 Fatia jogável | Unidade jogável | Minutos | CLI e Verificador | 1, mais até 2 correções |
| 3 Build e cenários | Unidade final | Minutos a horas | Desenvolvedor aprova | 1, mais até 2 correções |

A aprovação humana fica no nível 3 e na mudança de escopo, não a cada repetição de checagem.

### 6.5 Roteamento de falhas e controle de laços

| Classe | Exemplos de assinatura | Responsável | Ação | Gasta replanejamento? |
| --- | --- | --- | --- | --- |
| `environment` | `ENOENT`, `EINVAL`, `EPERM` ou `EACCES` no spawn; template de exportação ausente; SDK ausente | Desenvolvedor, orientado pelo Orquestrador | Corrigir com `ge-ms env`, refazer o `probe` e continuar a mesma tentativa | Não |
| `import` | recurso não encontrado, `.import` ausente, GUID quebrado | Especialista | Autocorreção local com `check quick` | Não |
| `compile` | erro de parse em GDScript, erro de compilação C# ou C++ | Especialista | Autocorreção, até 3 vezes | Não |
| `behavior` | cenário divergente da origem | Especialista e Verificador | Autocorreção ou escalonamento | Só se mudar critério ou escopo |
| `scope` | API inexistente na engine, unidade inviável | Planejador | Replanejamento incremental | Sim |

O detector de laço guarda `assinatura = hash(classe + primeira linha de erro normalizada)`. Se a mesma assinatura voltar depois de uma correção, o caso escala para o desenvolvedor com o histórico. Uma migração tem no máximo 2 replanejamentos sem decisão humana explícita.

### 6.6 Agentes como SOPs com capacidades rastreáveis

Cada agente declara o papel e as capacidades do modelo que implementa, o que pode e o que não deve ler, passos numerados, critério de conclusão, critérios de rejeição e regras de escalonamento. A governança que o CLI já garante sai da prosa. O agente pergunta `ge-ms next` em vez de deduzir o processo pela leitura de quatro arquivos.

```yaml
metadata:
  id: _ge-ms/migration/agents/godot-gdscript-lead.md
  role_in_model: Especialista de Destino
  capabilities_in_model: [portar-scripts, portar-cenas, vincular-assets, autocorrigir]
inputs:
  required: [unidade do plano, behavior-specs do sistema, asset-map.json]
  knowledge: [knowledge/godot-4/scene-format.md, recipes/ROTA/mapping.md]
  never_read: [logs completos, arquivos fora de unit.paths, binários de assets]
capabilities:
  portar-scripts:
    steps:
      - Ler a especificação de comportamento do sistema e a tabela de mapeamento da rota.
      - Para cada símbolo de origem da unidade, criar a contraparte e anotar a referência src arquivo:símbolo.
      - Traduzir o ciclo de vida pela tabela, por exemplo Step para _physics_process e Alarm para Timer.
      - Rodar ge-ms check quick nos arquivos alterados e corrigir até zerar erros, no máximo 3 ciclos.
    done_when:
      - Todo símbolo de origem da unidade tem contraparte anotada.
      - O check quick não aponta erros.
    reject_if:
      - Criou textura, som, mapa ou desenho procedural no lugar de conteúdo do asset-map.
      - Reescreveu uma mecânica sem referência à origem.
  vincular-assets:
    steps:
      - Usar apenas caminhos e IDs do asset-map gerado por ge-ms assets transfer.
      - Referenciar os recursos nas cenas e rodar ge-ms check bindings.
escalate:
  environment: devolver ao Orquestrador a saída de ge-ms check com classe environment
  scope: pedir replanejamento com motivo e unidades afetadas
output: attempts/ID.json
```

Os 5 papéis centrais seguem o mesmo esquema. As capacidades exatas saem dos contêineres de capacidades do diagrama, conferidos na R0.1. Uma proposta inicial:

| Papel | Capacidades |
| --- | --- |
| Orquestrador | Configurar migração; despachar pela resposta de `ge-ms next`; obter aprovações; reportar progresso e custo |
| Analista de Origem | Validar o inventário do `scan`; extrair especificações de comportamento por sistema; definir cenários de referência e roteiro de entrada; escolher a fatia jogável |
| Planejador | Avaliar viabilidade da rota com a receita; montar a tabela de mapeamento de símbolos; decompor em unidades com a fatia jogável primeiro; derivar critérios; aprovar o mapa de assets |
| Especialista de Destino | Portar scripts; portar cenas, rooms e níveis; vincular assets; mapear input; autocorrigir com `check quick` |
| Verificador | Executar cenários com roteiro próprio; comparar traços de estado, estrutura de cena e vínculos de assets; emitir parecer |

### 6.7 Pacotes de conhecimento e receitas de rota

```text
src/ge-ms/knowledge/<engine>/
  project-format.md     gramática dos arquivos (.tscn, .unity e .meta, .yy e .yyp)
  import-pipeline.md    como um asset passa a existir no projeto
  api-cheatsheet.md     ciclo de vida, input, física, timers, áudio
  error-catalog.md      assinatura → causa → correção
src/ge-ms/recipes/<origem>-to-<destino>/
  mapping.md            tabelas símbolo a símbolo e evento a evento
  pitfalls.md           diferenças de ordem de atualização, coordenadas, unidades
```

O conteúdo é escrito para as rotas do corpus experimental primeiro. O catálogo de erros cresce com os logs das execuções: cada falha nova vira uma entrada, o que transforma a experiência acumulada em capacidade em vez de regra.

### 6.8 Política de conteúdo original

1. `ge-ms source scan` gera `authored_content` com hashes e o grafo de referências da origem.
2. `ge-ms assets transfer` copia e gera os metadados do destino; o agente nunca cria assets.
3. `ge-ms check provenance` lista arquivos de mídia no destino que não estão no mapa nem são gerados pela engine. Cada um é uma violação, salvo exceção aprovada.
4. `ge-ms check bindings` confirma que cenas e recursos do destino referenciam os assets mapeados.
5. O relatório de verificação traz **ARR**, a taxa de reaproveitamento (originais mapeados e referenciados sobre originais no escopo), e **NAC**, a contagem de assets novos.

### 6.9 Níveis de maturidade por engine e rota

| Nível | Requisito | Situação atual |
| --- | --- | --- |
| L0 Declarado | ID e perfil | — |
| L1 Agentes | Especialistas e guia no perfil | Godot, Unity, Unreal e GameMaker |
| L2 Ambiente e inventário | `probe` e `scan` | Nenhuma |
| L3 Conteúdo e validação | `assets transfer`, `check quick`, `classify` | Nenhuma |
| L4 Validado | Corpus migrado com métricas publicadas | Nenhuma |

A documentação deveria anunciar o nível de cada rota. Hoje o README anuncia as quatro engines sem distinção.

## 7. Roadmap

Tamanho relativo: P (até 3 dias), M (1 a 2 semanas), G (3 semanas ou mais).

### Fase 0 — Base experimental (antes de mudar o código)

| ID | Entrega | Tam. | Critério de aceite |
| --- | --- | :---: | --- |
| R0.1 | Exportação do modelo e matriz de rastreabilidade completa | P | Todo elemento rotulado mapeado ou marcado como desvio justificado |
| R0.2 | Corpus: 3 jogos (canônico, não canônico, conteúdo autoral rico) × 2 ou 3 rotas, com roteiro de entrada e oráculo de estado. Formato do traço e comparação prontos no harness (`oracle`) | M | Cada jogo roda o roteiro e grava um traço determinístico |
| R0.3 | Harness: instala uma versão marcada, roda com papel humano roteirizado e coleta tokens, tempo e eventos. **Implementado** em [`research/harness`](../research/harness/README.md); validado com o agente roteirizado | M | Uma execução completa sem intervenção manual não roteirizada |
| R0.4 | Linha de base com a versão `0809196`, N ≥ 3 por célula. Configuração A pronta em `ablation.json`; execução com LLM pendente | M | Dados brutos e métricas publicados no repositório de experimentos |
| R0.5 | Protocolo de codificação de falhas (MAST e classes de domínio). **Livro de códigos e ferramentas implementados** ([protocolo](../research/protocolo-experimental.md), §8; `failures --blind` e `kappa`) | P | Concordância κ ≥ 0,7 em uma amostra |

### Fase 1 — Romper o laço de replanejamento

| ID | Entrega | Tam. | Hipótese e métrica |
| --- | --- | :---: | --- |
| R1.1 | `environment.json` e `ge-ms env probe\|set`. Checagens do plano referenciam perfis do ambiente por ID; o hash do plano não inclui caminhos | M | H1: replanejamentos por causa de ambiente caem a 0 |
| R1.2 | Pré-verificação no diagnóstico: `probe`, carga headless do destino e uma exportação vazia | M | Falhas de ambiente detectadas antes do planejamento |
| R1.3 | Classificador de falhas e tabela de roteamento, com `ENOENT` e `EINVAL` como ambiente | P | Proporção de falhas roteadas corretamente |
| R1.4 | Invalidação seletiva: hash por unidade; o replan mantém tentativas de unidades inalteradas | M | Unidades refeitas por replan; conformidade com o modelo |
| R1.5 | Detector de laço e orçamento de replanejamentos | P | Laços com a mesma assinatura ≤ 1 |
| R1.6 | Saídas compactas por padrão, com `--full` sob demanda | P | Tokens por chamada de CLI |

**Situação: R1.1 a R1.6 implementados** no commit `e28d5b0`, a partir de `0809196`.

| Item | Como ficou |
| --- | --- |
| R1.1 | `migration-environment.json` guarda ferramentas e comandos de build, teste e preflight. Planos novos referenciam os comandos com `uses` e são recusados se trouxerem comandos embutidos. A aprovação de validação inclui os comandos resolvidos, então corrigir o ambiente pede nova aprovação de validação, não um novo plano. |
| R1.2 | `ge-ms env check` localiza executáveis, confere versões e roda os preflights. O diagnóstico só passa para o planejamento com uma checagem aprovada do registro atual. Os perfis de engine ganharam um guia `environment` com ferramenta, preflight, build e teste. |
| R1.3 | `failure-classes.js` classifica falhas por código de lançamento e por padrões do log, com assinatura e resumo. `finish` encaminha falhas de ambiente para um `environment_block` mesmo que o agente peça replanejamento; o replanejamento fica recusado enquanto o bloqueio existir. `.cmd` e `.bat` rodam pelo shell no Windows. |
| R1.4 | Cada aprovação registra o digest de cada unidade. Após `ge-ms replan`, a nova revisão mantém as tentativas aprovadas das unidades inalteradas (`carried_units`). |
| R1.5 | A mesma assinatura de falha depois de uma correção bloqueia a unidade na hora. `max_replans` (padrão 2) exige `--override-budget` com decisão explícita do desenvolvedor. |
| R1.6 | `ge-ms status` é compacto por padrão; resultados de checagem trazem um resumo do log em vez de exigir a leitura do log bruto. |

**Medição no harness, sem modelo (cenário `env-failure`, executável de build inexistente):**

| Métrica | GE-MS `0809196` | Fase 1 |
| --- | ---: | ---: |
| Replanejamentos | 1 | 0 |
| Tentativas de implementação | 4 | 2 |
| Aprovações de plano | 2 | 1 |
| Aprovações de validação | 2 | 1 |
| Turnos do desenvolvedor | 16 | 11 |
| Onde a falha apareceu | Build final | `ge-ms env check`, na configuração |

No caminho sem falha, as duas versões têm os mesmos 11 turnos. Os tokens desses cenários são sintéticos e não medem custo real; a magnitude com agentes LLM depende da linha de base (R0.4).

### Fase 2 — Validação incremental barata

| ID | Entrega | Tam. | Hipótese e métrica |
| --- | --- | :---: | --- |
| R2.1 | `ge-ms check quick` por engine, com resumo e cache | M | H2: tokens por migração concluída caem em relação à linha de base sem aumentar falhas na unidade final |
| R2.2 | Observação jogável executável (smoke headless) ou tarefa explícita ao desenvolvedor | M | Evidências jogáveis com execução registrada: 100 % |
| R2.3 | Orçamentos por nível da pirâmide | P | Execuções por nível |

**Situação: R2.1 a R2.3 implementados** no commit `fd14d5e`.

| Item | Como ficou |
| --- | --- |
| R2.1 | `static-checks.js` resolve, sem engine, as referências que a engine carregaria: `res://` em cenas, recursos, scripts e `project.godot` (Godot); caminhos e registro de recursos em `.yy`/`.yyp` com vírgulas finais (GameMaker); `.meta`, GUIDs duplicados e órfãos (Unity); módulos do `.uproject` e `#include "*.generated.h"` (Unreal); e sintaxe JSON. `ge-ms check quick` soma essas checagens aos comandos `quick` do registro de ambiente (por exemplo o parser de GDScript), com cache por conteúdo de arquivo e no máximo 20 linhas de saída. `ge-ms attempt finish` recusa uma unidade com checagem rápida falhando e registra o caso no histórico. |
| R2.2 | A checagem jogável pode usar um comando `smoke` do registro de ambiente. Roda com `ge-ms attempt run` sem aprovação do desenvolvedor, pode repetir após correção e só vale para os arquivos em que rodou. Sem smoke, a observação continua a cargo do desenvolvedor. |
| R2.3 | Checagens rápidas sem limite (baratas e em cache); smoke limitado por `smoke_budget` (3 por tentativa); build e teste final continuam com aprovação humana. Os perfis de engine descrevem o que cada nível usa em cada engine. |

**Medição no harness, sem modelo:**

| Cenário | Métrica | GE-MS `0809196` | Fases 1 e 2 |
| --- | --- | ---: | ---: |
| `broken-reference` (cena aponta `res://scripts/snak.gd`) | Turnos | 13 | 11 |
| | Tentativas (falhas) | 4 (1) | 2 (0) |
| | Aprovações de validação | 2 | 1 |
| | Onde o erro apareceu | Teste final | `ge-ms check quick`, dentro da unidade |
| `env-failure` | Turnos / replanejamentos | 16 / 1 | 11 / 0 |
| `happy` | Turnos / tentativas | 11 / 2 | 11 / 2 |

O caminho sem falha não ganhou turnos nem tentativas com os novos níveis de validação. Os tokens desses cenários são sintéticos; a magnitude com agentes LLM depende da linha de base (R0.4).

### Fase 3 — Conteúdo original

| ID | Entrega | Tam. | Hipótese e métrica |
| --- | --- | :---: | --- |
| R3.1 | `ge-ms source scan` | M | `authored_content` gerado sem LLM |
| R3.2 | `ge-ms assets transfer` por engine | G | H3: ARR ≥ 95 % e NAC = 0 sem exceção aprovada |
| R3.3 | `check provenance` e `check bindings` | M | Detecção de substituições plantadas: 100 % |
| R3.4 | ARR e NAC no relatório de verificação | P | — |

**Situação: R3.1 a R3.4 implementados** no commit `c8b3e0f`.

| Item | Como ficou |
| --- | --- |
| R3.1 | `ge-ms source scan` grava `source-inventory.json`: hash de cada arquivo, conteúdo autoral (assets, mapas, animações) com as regras de cada engine de origem e os arquivos que o referenciam. O diagnóstico pode omitir `authored_content` e herdar o inventário; o que ficar de fora vai para `excluded_content` com motivo, e um diagnóstico que deixa um original de fora em silêncio é recusado. Isso também elimina a transcrição de listas de assets pelo LLM. |
| R3.2 | `ge-ms assets transfer` copia os originais mapeados da unidade aberta, grava `.meta` com GUID estável no Unity e prepara importações do Unreal em `unreal-import.py` para o commandlet de Python do editor. Mapeamentos `adapt` continuam com o implementador. |
| R3.3 | Na instalação, o GE-MS registra a mídia do template como linha de base. `ge-ms check content` aponta mídia nova (nem original, nem template, nem exceção aprovada) e verifica se cada original preservado é referenciado por cena, recurso, script ou registro do projeto (Godot por `res://`, GameMaker por caminhos `.yy`, Unity por GUID; Unreal fica como `unknown`). `ge-ms attempt finish` recusa mídia nova; a passagem para verificação recusa originais ausentes ou sem uso. |
| R3.4 | O handoff para verificação grava `content_report` com a taxa de reaproveitamento (`arr`), mídia nova, excluídos e exceções, e `content-report.json` serve de evidência para o Verificador. |

**Medição no harness, sem modelo (cenário `substituted-asset`: o agente desenha um sprite e o referencia no lugar do original):**

| Métrica | GE-MS `0809196` | Fases 1 a 3 |
| --- | ---: | ---: |
| Migração concluída | Sim | Sim |
| ARR por bytes (cópia existe) | 1,00 | 1,00 |
| ARR por uso (cópia referenciada) | 0,67 | 1,00 |
| Mídia nova | 1 | 0 |
| Turnos | 11 | 11 |

A linha do ARR por bytes mostra por que a verificação antiga não percebia o problema: o original é copiado, mas o jogo usa o substituto. É o sintoma relatado na migração para Godot. A medida "ARR por uso" é calculada pelo harness de forma independente do código do GE-MS. Nos outros três cenários, as Fases 1 a 3 mantêm os resultados das fases anteriores.

### Fase 4 — Reestruturação dos agentes

| ID | Entrega | Tam. | Hipótese e métrica |
| --- | --- | :---: | --- |
| R4.1 | Esquema de agente SOP com validação | M | Todo agente passa no schema e cobre suas capacidades da matriz |
| R4.2 | Reescrita dos 5 papéis com capacidades do modelo e `ge-ms next` | G | H4: critérios aprovados sobem e tentativas por unidade caem |
| R4.3 | Pacotes de conhecimento, começando por Godot e pela engine de origem do corpus | G | Falhas `import` e `compile` por unidade |
| R4.4 | Receitas para as rotas do corpus | G | Cobertura de símbolos |
| R4.5 | Anotações `src:` e checagem de cobertura de símbolos | M | H5: cobertura ≥ 95 % e menos reescrita no jogo não canônico |

**Situação: R4.1 a R4.5 implementados** no commit `ea082e3`. As capacidades seguem a proposta do §6.6 e precisam ser conferidas com o diagrama (R0.1); cada agente registra isso em `model.status`.

| Item | Como ficou |
| --- | --- |
| R4.1 | O schema de agente ganhou `model` (tipo de agente e capacidades do modelo), `reads`/`never_read` e `capabilities`: cada uma com objetivo, entradas, conhecimento a carregar, passos numerados, critério de conclusão, critérios de rejeição, escalonamento e saída. O compilador gera essas seções no Markdown, e um teste confere que toda capacidade declarada no modelo e todo comando do menu têm procedimento. |
| R4.2 | Os cinco papéis e os quatro líderes de implementação foram reescritos como procedimentos. O Orquestrador abre cada turno com `ge-ms next`, que devolve fase, papel, agente, comando, capacidade e comandos de CLI a partir do estado registrado; ele não precisa mais reler os quatro workflows para decidir o próximo passo. |
| R4.3 | Pacotes de conhecimento para Godot 4 (formato de projeto e de cena, importação de assets, catálogo de erros com assinatura → classe → correção) e GameMaker (registros `.yyp`/`.yy`, eventos e seus arquivos, sprites, rooms, velocidade do jogo), instalados em `_ge-ms/migration/knowledge/`. Depois, os pacotes de Unity 6 e Unreal 5 e a importação de assets do GameMaker completaram as quatro engines, e o classificador passou a reconhecer as falhas de ambiente de Unity e Unreal (licença, projeto aberto em outro editor, Visual Studio ausente, alvo do editor não compilado). |
| R4.4 | Receita GameMaker → Godot 4 com tabelas de estrutura, eventos, tempo, variáveis embutidas (incluindo a inversão do sentido dos ângulos e `z_index = -depth`) e modos de mapeamento de conteúdo. Depois, as receitas cobriram os 12 pares ordenados das quatro engines, e um teste exige uma receita para cada par. |
| R4.5 | `ge-ms check coverage` lista funções e eventos da origem (GML, GDScript, C#, C++, Java, JavaScript, Lua, Python) e verifica quais têm uma anotação `src:` no destino. A cobertura é registrada no handoff para verificação, sem bloquear. |

**Composição dos prompts (classificador do Apêndice A)**

| Conjunto | `0809196` | `c8b3e0f` | Fase 4 |
| --- | --- | --- | --- |
| Núcleo: palavras / governança / domínio | 4.405 / 59 % / 5 % | 4.994 / 59 % / 4 % | 6.535 / 60 % / 4 % |
| Líderes de engine: palavras / governança / domínio | 1.051 / 19 % / 48 % | 1.050 / 18 % / 48 % | 2.380 / 37 % / 31 % |
| Conhecimento e receitas, carregados sob demanda | — | — | 2.356 / 5 % / 58 % |

O classificador por palavras-chave não separa uma regra de governança de um passo que usa uma ferramenta: os passos novos citam comandos `ge-ms` e por isso contam como governança. O conhecimento técnico saiu da prosa dos papéis e foi para os pacotes, que só entram no contexto quando a capacidade pede. O prompt compilado do Orquestrador cresceu de 1.472 para 1.947 palavras, e em troca ele deixa de ler as instruções de workflow da fase (cerca de 630 palavras por fase) antes de cada roteamento. Por estimativa, o custo por turno fica próximo de neutro, mas isso não foi medido. Nenhuma dessas mudanças pode ser medida pelo agente roteirizado, que não lê prompts: o efeito sobre qualidade e tokens (H4, H5) depende de execuções com LLM (R0.4).

### Fase 5 — GameMaker

| ID | Entrega | Tam. | Critério |
| --- | --- | :---: | --- |
| R5.1 | Fixar versões do IDE e do runtime | P | Versões no perfil e no README |
| R5.2 | Adaptador: parser tolerante de `.yy`/`.yyp`, registro de recursos, wrapper do Igor, `check quick` de consistência | G | Projeto gerado abre no IDE fixado |
| R5.3 | Pacote de conhecimento GameMaker | M | — |
| R5.4 | Corpus nas rotas com GameMaker | M | Marcar como experimental até atingir L4 |

**Situação: implementado sem validação em engine**, por decisão do desenvolvedor, no commit `a23876c`.

| Item | Como ficou |
| --- | --- |
| R5.1 | O perfil declara `support` (nível L3, experimental, sem versões validadas) e o instalador avisa. A versão exata do IDE e do runtime fica no setup de cada migração, como orientado no perfil e no README. |
| R5.2 | `ge-ms check quick` passa a apontar arquivos de evento ausentes da `eventList` do objeto (o IDE os ignora sem aviso) e entradas da `eventList` sem arquivo. `ge-ms project register` registra recursos no `.yyp` e eventos na `eventList` copiando uma entrada que o projeto já tem, para seguir o formato da versão do IDE; o parser tolerante e a checagem de registro vêm da Fase 2. O wrapper do Igor continua como comando no registro de ambiente, orientado pelo perfil. |
| R5.3 | Catálogo de erros do GameMaker (checagens, Igor e ambiente, compilação e execução) e receita Godot 4 → GameMaker, complementando o formato de projeto da Fase 4. |
| R5.4 | Não executado: exige o GameMaker instalado. Os quatro perfis ficam marcados como experimentais até uma migração de referência (nível L4). |

O que precisa de validação com o IDE: o formato das entradas novas quando o projeto não tem nenhuma para copiar (o GE-MS avisa nesse caso), os nomes de eventos e arquivos do catálogo e da receita, e as mensagens de erro citadas.

### Fase 6 — Avaliação final

Ablação incremental das configurações A (linha de base) a F (arquitetura completa), análise estatística e redação. A ordem das fases é deliberada: a Fase 0 vem primeiro porque sem linha de base não há como demonstrar melhoria; a Fase 1 ataca o custo que aparece agora.

**Situação: ferramentas de avaliação implementadas** no commit `8b2ee93`; a ordem aleatória e o oráculo de estado vêm a partir dele, ainda sem commit. As execuções com LLM dependem do corpus (R0.2) e de uma máquina com as engines.

| Item | Como ficou |
| --- | --- |
| Protocolo | [`research/protocolo-experimental.md`](../research/protocolo-experimental.md) fixa, para registro antes das execuções: questões, hipóteses H1–H5 com regra de decisão, desenho A–F com N = 5 por célula em ordem aleatória, corpus, medidas, plano de análise, codificação de falhas, ameaças e registro de desvios. |
| Ablação | `ge-ms-harness matrix` gera uma especificação por configuração a partir de um modelo. [`ablation.json`](../research/experiments/ablation.json) lista o commit de cada fase, e o harness instala cada commit a partir de um clone em cache. |
| Análise | `ge-ms-harness analyze` compara duas configurações com mediana e quartis, diferença de medianas com IC 95 % por bootstrap (semente fixa), δ de Cliff, Mann-Whitney sobre as execuções, Wilcoxon sobre as medianas por célula, Fisher para o sucesso e Holm na família de medidas. As funções ficam em `research/harness/lib/stats.js`, sem dependências, testadas com valores exatos calculados à mão. |
| R0.5 | `ge-ms-harness failures --blind` extrai falhas, bloqueios e replanejamentos com o trecho do turno do agente. Na versão cega, configuração e rota ficam ocultas, as linhas são embaralhadas e a chave vai para um arquivo à parte. `ge-ms-harness kappa` calcula o κ de Cohen entre dois codificadores e lista as divergências. |
| Ordem aleatória | `ge-ms-harness schedule --seed` sorteia a ordem de todas as repetições; a ordem depende só da semente e do conjunto de especificações, e grava o digest de cada uma. `ge-ms-harness campaign` roda a ordem uma execução por vez: rodar de novo retoma depois da última concluída, uma execução interrompida é repetida e marcada no log, e uma especificação alterada depois do sorteio é recusada. A posição de cada execução vai para `campaign_order`, para verificar a deriva. |
| Oráculo de estado | Os jogos gravam um objeto JSON por passo do roteiro (`step` e o estado observado). `ge-ms-harness oracle` compara o traço do destino com o da origem campo a campo, com campos ignorados, tolerâncias e nomes equivalentes fixados antes das execuções. Com `oracle` na especificação, o harness roda o jogo migrado ao fim de cada execução concluída; `oracle_agreement` entra em `runs.csv`, no resumo e em `analyze`. A instrumentação de cada jogo é parte do corpus (R0.2). |

**Demonstração da ablação com o agente roteirizado** (4 cenários × 6 configurações, N = 1, rota GameMaker → Godot 4 no fixture `mini-snake`). Cada célula traz os turnos do desenvolvedor e, quando diferentes de zero, replanejamentos, tentativas falhas, ARR (originais usados) e mídias novas.

| Configuração | `happy` | `env-failure` | `broken-reference` | `substituted-asset` |
| --- | --- | --- | --- | --- |
| A `0809196` | 11 | 16; 1 replan.; 1 falha | 13; 1 falha | 11; ARR 0,67; 1 nova |
| B Fase 1 `e28d5b0` | 11 | 11, falha no `env check` | 13; 1 falha | 11; ARR 0,67; 1 nova |
| C Fase 2 `fd14d5e` | 11 | 11 | 11, falha no `check quick` | 11; ARR 0,67; 1 nova |
| D Fase 3 `c8b3e0f` | 11 | 11 | 11 | 11; ARR 1,00, bloqueio de conteúdo |
| E Fase 4 `ea082e3` | 11 | 11 | 11 | 11; ARR 1,00 |
| F Fase 5 `a23876c` | 11 | 11 | 11 | 11; ARR 1,00 |

Leitura:

- Cada efeito aparece na fase que o projetou, no cenário que o provoca, e se mantém nas fases seguintes. A Fase 1 tira o replanejamento por ambiente (16 → 11 turnos, 4 → 2 tentativas). A Fase 2 tira a tentativa falha por referência quebrada, que passa a ser corrigida dentro da tentativa (13 → 11 turnos, 2 → 1 aprovação de validação). A Fase 3 tira a substituição de conteúdo (ARR 0,67 → 1,00, 1 → 0 mídia nova). O caminho sem falha tem 11 turnos em todas as configurações.
- E e F não mudam o processo do agente roteirizado, como esperado: ele segue um roteiro fixo e não lê os prompts dos agentes nem os pacotes de conhecimento. Os efeitos das Fases 4 e 5 (H4, H5) só podem ser medidos com LLM. A única diferença visível em E é que o GE-MS passa a relatar a cobertura de símbolos (1,0).
- `analyze` roda de ponta a ponta sobre esses dados (F × A: sucesso 4/4 nos dois; turnos 12 → 11 em mediana; p de Holm = 1). Com N = 1 por célula e agente determinístico, os valores-p não são testes, como define o protocolo (§7): as diferenças acima são descrições exatas do mecanismo. Os tokens são sintéticos e proporcionais aos turnos. O tempo de relógio de A é maior mesmo no caminho sem falha (1,18 contra 0,94 min, com os mesmos 11 turnos), então mede o harness e a instalação, provavelmente a chamada de status repetida quando `--full` não existe, e não entra na leitura.
- **Desvio do harness encontrado e corrigido.** Na primeira rodada, as quatro execuções de B pararam no limite de turnos: o agente roteirizado gravava uma checagem `smoke`, que só existe a partir da Fase 2, no registro de ambiente de uma instalação da Fase 1, e repetia o diagnóstico recusado. O agente passou a incluir a checagem só quando a instalação declara `validation_policy: incremental`, e as quatro especificações de B rodaram de novo. Fica registrado porque é o tipo de desvio que o protocolo exige anotar, e porque mostra que o agente roteirizado precisa ser conferido contra cada commit da ablação.

Pendências da avaliação: o corpus (R0.2), a linha de base com LLM (R0.4), o registro do protocolo e as execuções A–F com N = 5 dependem de uma máquina com as engines e de orçamento de LLM. A meta de κ ≥ 0,70 (R0.5) depende da codificação dessas execuções, e a matriz de rastreabilidade (R0.1) continua dependendo do diagrama legível.

## 8. Metodologia de avaliação

### 8.1 Enquadramento

**Design Science Research** (Hevner et al., 2004; Peffers et al., 2007). O GE-MS é o artefato, e cada versão marcada é uma iteração com problema, objetivo, projeto, demonstração e avaliação. As iterações existentes viram dados históricos: I0 v1 (build por unidade), I1 sem builds intermediários, I2 política de assets. A partir da Fase 1, cada iteração testa hipóteses registradas antes da execução.

### 8.2 Variáveis

| Tipo | Variáveis |
| --- | --- |
| Independente | Configuração do GE-MS (versão marcada ou fator da ablação) |
| Dependentes: custo | Tokens de entrada, saída, cache e raciocínio por fase; custo em US$; tempo de relógio; chamadas de ferramenta |
| Dependentes: eficácia | Migração concluída (sim ou não); taxa de critérios aprovados; ARR; NAC; cobertura de símbolos; concordância de traço de estado com o oráculo |
| Dependentes: processo | Tentativas por unidade; replanejamentos; falhas por classe; intervenções humanas; laços com assinatura repetida |
| Controladas | Modelo e versão, esforço de raciocínio, IDE e versão, versões das engines, máquina, política humana roteirizada |

### 8.3 Desenho

- **Corpus.** Inclua um jogo **não canônico**, com mecânica própria. Em um jogo canônico como Snake, um bom resultado pode vir de reescrita a partir do conhecimento prévio do modelo, e não de migração (RC-11).
- **Repetições.** N = 5 por célula (configuração × jogo × rota) quando o orçamento permitir, e no mínimo N = 3, com o estudo então reportado como exploratório.
- **Pareamento.** Compare configurações no mesmo jogo e rota.
- **Estatística.** Mediana e IQR; teste de Wilcoxon pareado; tamanho de efeito delta de Cliff; IC por bootstrap. Para taxas de sucesso, IC de Wilson.
- **Papel humano roteirizado.** Uma política fixa de aprovação, por exemplo aprovar se o plano passa no contrato e pedir a correção X no caso Y, elimina a variação do experimentador.
- **Higiene do repositório.** Uma hipótese por commit ou tag (`exp/I3-env-separado`). Mudanças amplas como `c958b68` impedem atribuir efeitos.

### 8.4 Ameaças à validade (Wohlin et al., 2012)

| Tipo | Ameaça | Mitigação |
| --- | --- | --- |
| Interna | Várias mudanças por iteração; atualização silenciosa do modelo pelo provedor | Ablação incremental; registrar a versão do modelo e a data de cada execução |
| Interna | Variação do comportamento humano | Papel humano roteirizado |
| Construto | Tokens como proxy de custo; critérios escritos pelo próprio sistema como proxy de equivalência | Reportar US$ e tempo; usar oráculo de traço independente do GE-MS |
| Construto | Evidência produzida pelo agente sem execução (RC-12) | Toda evidência deve ter um log de execução vinculado |
| Externa | Poucos jogos, jogos pequenos, poucas rotas | Declarar o escopo; incluir um jogo não canônico e um com conteúdo rico |
| Conclusão | N pequeno e estocasticidade | Repetições, IC e tamanho de efeito; evitar conclusões a partir de uma execução |

## 9. Dados necessários para a próxima etapa

1. O modelo exportado em resolução legível, ou `modelagem-prometheus-migracao.md` (R0.1).
2. Da migração para Godot: o log da sessão Codex (JSONL), `_ge-ms/_state/history/` e `_ge-ms-output/` do projeto de destino. Com eles, as hipóteses [H] do §5 viram contagens: replanejamentos por classe, assinaturas repetidas e assets substituídos.
3. As rotas e os jogos já testados, com as versões das engines.
4. O orçamento disponível para execuções, para dimensionar N.

## Referências

- Anthropic (2024). *Building effective agents*.
- Anthropic (2025a). *Effective context engineering for AI agents*.
- Anthropic (2025b). *Writing effective tools for agents — with agents*.
- Anthropic (2025c). *How we built our multi-agent research system*.
- Cemri, M. et al. (2025). *Why Do Multi-Agent LLM Systems Fail?* arXiv:2503.13657.
- Hevner, A. R.; March, S. T.; Park, J.; Ram, S. (2004). Design Science in Information Systems Research. *MIS Quarterly*, 28(1).
- Hong, S. et al. (2024). MetaGPT: Meta Programming for a Multi-Agent Collaborative Framework. *ICLR*.
- Huang, J. et al. (2024). Large Language Models Cannot Self-Correct Reasoning Yet. *ICLR*.
- Padgham, L.; Winikoff, M. (2004). *Developing Intelligent Agent Systems: A Practical Guide*. Wiley.
- Pan, R. et al. (2024). Lost in Translation: A Study of Bugs Introduced by Large Language Models while Translating Code. *ICSE*.
- Peffers, K. et al. (2007). A Design Science Research Methodology for Information Systems Research. *Journal of Management Information Systems*, 24(3).
- Wohlin, C. et al. (2012). *Experimentation in Software Engineering*. Springer.
- Yang, J. et al. (2024). SWE-agent: Agent-Computer Interfaces Enable Automated Software Engineering. *NeurIPS*.

## Apêndice A — Reprodução das métricas

Execute na raiz do repositório com Node 20 ou mais recente.

**Evolução por commit** (`evolution.mjs`):

```js
import { execSync } from 'node:child_process';
const sh = c => execSync(c, { encoding: 'utf8', maxBuffer: 1e8 });
const prompt = /^src\/ge-ms\/.*(\.agent\.yaml|instructions\.md|workflow\.yaml|engine-profile\.yaml|templates\/.*\.(md|json))$/;
const rule = /\b(must|only|never|before|exactly|requires?|do not|stop|reserve|separate(ly)?|explicit(ly)?)\b/gi;
for (const c of process.argv.slice(2)) {
  const files = sh(`git ls-tree -r --name-only ${c}`).split('\n');
  let words = 0, rules = 0;
  for (const f of files.filter(f => prompt.test(f))) {
    const t = sh(`git show ${c}:${f}`);
    words += t.split(/\s+/).filter(Boolean).length;
    rules += (t.match(rule) || []).length;
  }
  let throws = 0;
  for (const f of files.filter(f => /^src\/ge-ms\/.*\.js$/.test(f))) {
    throws += (sh(`git show ${c}:${f}`).match(/throw new Error/g) || []).length;
  }
  console.log(c, { words, rules, throws });
}
```

```shell
node evolution.mjs 2d2f52e 6c922ae 95044f7 499c78d 9f7f9f0 c958b68 df82906 c98125f 32e3b69 f9334ed
```

**Ablação com o agente roteirizado** (Fase 6). As especificações em `research/experiments/ablation/` saem de `matrix` (um modelo por cenário); as execuções vão para `ablation/runs/`, fora do git.

```shell
for s in "" -env-failure -broken-reference -substituted-asset; do node research/harness/bin/ge-ms-harness.js matrix research/experiments/example-scripted$s.json research/experiments/ablation.json --out research/experiments/ablation; done
for f in research/experiments/ablation/*.json; do node research/harness/bin/ge-ms-harness.js run "$f"; done
node research/harness/bin/ge-ms-harness.js report research/experiments/ablation/runs
node research/harness/bin/ge-ms-harness.js analyze research/experiments/ablation/runs --baseline A-0809196 --treatment F-fase5
node research/harness/bin/ge-ms-harness.js failures research/experiments/ablation/runs --blind
```

**Composição dos prompts** (`classify.mjs`): divide os arquivos em frases com mais de 3 palavras e classifica cada uma pelas expressões abaixo.

```js
const gov = /\b(ge-ms|attempts?|approv\w*|digest|sha-?256|revision|handoff|advance|actor|replan\w*|retry|cli|contract|orchestrator|verifier|record(ed|s)?|evidence|blocker|phase|workflow|dispatch|delegat\w*|session|developer)\b/i;
const dom = /\b(script|scene|node|assets?|sprite|tile\w*|signal|physics|input|animation|room|object|prefab|blueprint|gdscript|gml|c#|c\+\+|class|lifecycle|_ready|_process|import\w*|texture|audio|layer|collision|export|resource|editor|uasset|tscn|yyp?|instance|timer|camera|ui|umg|component|godot|unity|unreal|gamemaker)\b/i;
```

```shell
node classify.mjs HEAD '^src/ge-ms/(core|modules)/.*(agent\.yaml|instructions\.md)$'
node classify.mjs HEAD '^src/ge-ms/engine-profiles/.*agent\.yaml$'
node classify.mjs aacb139 '^src/modules/engines/.*agent\.yaml$'
```
