# Guia de publicação do GEMS no npm

Use Node.js 20 ou mais recente e uma conta npm com permissão para publicar `@edu.art/gems`. O pacote usa o escopo `@edu.art` e instala o comando `gems`. Execute os comandos de preparação e publicação na raiz do repositório GEMS.

## Conferir o conteúdo do pacote

```sh
npm install
npm pack --dry-run
```

O `npm pack --dry-run` lista os arquivos que iriam para o `.tgz`. O campo `files` de `package.json` define as inclusões do projeto. A tabela resume o conteúdo esperado para a beta atual.

| Caminho | Conteúdo | Arquivos |
| --- | --- | ---: |
| Raiz | `package.json`, `README.md`, `LICENSE` e `CHANGELOG.md` | 4 |
| `bin/` | `gems.js`, o ponto de entrada da CLI | 1 |
| `src/` | CLI, instalador, instruções para IDEs, agentes, perfis de engine, workflows e templates de migração | 62 |
| `tools/` | Bibliotecas do instalador, validador e esquemas JSON | 11 |
| `docs/` | `NPM-PUBLISH-GUIDE.md` e `prometheus-implementation-deviations.md`, ambos citados pelo README | 2 |
| **Total** | | **80** |

Cada perfil de engine, agente, workflow e template aparece como um arquivo na listagem. A contagem pode mudar em versões futuras. Confira a distribuição pelo conteúdo e pelas regras de `files`. Testes, scripts de desenvolvimento, cobertura, `node_modules` e diretórios vazios ficam fora do arquivo.

## Validar a instalação local

```sh
npm run prepublishOnly
```

Esse comando roda o lint, valida os esquemas, executa os testes unitários e de integração e depois cria e instala o `.tgz` em um projeto temporário para testar a CLI e o fluxo de migração. O `npm publish` executa essas mesmas verificações ao publicar a partir da raiz do repositório.

Para experimentar a CLI em um projeto de destino de teste, gere o arquivo com `npm pack`. Abra um terminal na raiz do projeto de destino e use o caminho absoluto do `.tgz` informado pelo npm.

```sh
npm exec --package="<caminho absoluto para o arquivo .tgz>" -- gems --version
npm exec --package="<caminho absoluto para o arquivo .tgz>" -- gems install
```

## Configurar a autenticação para publicar

Para publicar manualmente, ative a autenticação de dois fatores (2FA) na conta que tem permissão para publicar `@edu.art/gems`. No site do npm, abra o menu do perfil, entre em **Account**, selecione **Two-Factor Authentication** e clique em **Enable 2FA**. Registre um método compatível, como Windows Hello ou uma chave de segurança. [Instruções de configuração do 2FA](https://docs.npmjs.com/configuring-two-factor-authentication/)

Entre novamente pelo terminal e confirme que `npm whoami` mostra a mesma conta.

```sh
npm login --auth-type=web
npm whoami
```

Se o registro retornar `E403` com a mensagem sobre 2FA, confira se o 2FA está ativo nessa conta e refaça o login. O sucesso de `npm whoami` confirma a identidade da sessão. A autorização de publicação é verificada pelo registro ao executar `npm publish`. [Requisitos de publicação do npm](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/)

## Publicar e verificar a beta

Confira a versão em `package.json`. Use `--access public` para disponibilizar o pacote com escopo publicamente e confirme o 2FA se solicitado. Se publicar com token, confira se ele tem permissão de escrita para o escopo `@edu.art`. [Publicação de pacotes públicos com escopo](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/)

```sh
npm publish --tag beta --access public
npm view "@edu.art/gems" dist-tags
npm view "@edu.art/gems@beta" version
```

Confira se a tag `beta` aponta para a versão publicada. A tag `latest` é a referência padrão de instalação sem tag. Na raiz de um projeto de destino de teste, experimente a versão publicada com `npm exec --package="@edu.art/gems@beta" -- gems install`. [Documentação de dist-tags do npm](https://docs.npmjs.com/adding-dist-tags-to-packages/)

Para preparar a próxima beta na mesma linha de versão, use `npm version prerelease --preid=beta` com a árvore de trabalho limpa. O comando cria um commit e uma tag Git por padrão. Repita as verificações com a nova versão antes de publicar. [Documentação de `npm version`](https://docs.npmjs.com/cli/commands/npm-version/)

## Publicar uma versão estável

Defina uma versão estável em `package.json` e repita as verificações locais. Publique com `npm publish --tag latest --access public` e confirme a versão com `npm view "@edu.art/gems@latest" version`.
