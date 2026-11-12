# E2E da extensão R1

Roteiro representativo das nove features com SPA/API reais, sem interceptação ou mocks. Fixtures sintéticas são criadas por HTTP em organizações únicas por execução; presença individual é criada como ausência e corrigida pela interface, conferindo identidade/versão e preservação do registro de outro aluno. Há recusa de escrita obsoleta, papel sem permissão e isolamento entre organizações. O cadastro institucional e login também são exercitados pela interface.

Pré-condições: backend efêmero em `http://localhost:3003`, SPA em `http://localhost:4200`, dependências existentes e configuração `.playwright/cli.config.json` com Playwright CLI/Chrome funcional. O roteiro não instala ferramentas, não inicia serviços nem altera o relógio. Datas derivam do UTC corrente; eventos são futuros. Não usar banco real ou dados de usuários.

```bash
source /tmp/product-workflow-tools/browser/env.sh
PRODUCT_WORKFLOW_PLAYWRIGHT_CLI=/tmp/product-workflow-tools/browser/node_modules/.bin/playwright-cli \
  /workspace/.venv/bin/python tests/e2e/r1-extension/run.py
```

`run.py` chama `playwright-cli run-code` por argumentos de subprocesso, carregando os cinco cenários JavaScript. Não usa a API Node do Playwright diretamente. `--api`, `--spa`, `--docs`, `--output` e `--session` permitem configurar execução local; a origem da SPA precisa estar autorizada pela API. Use uma sessão CLI exclusiva se houver outra automação.

Resultado e logs opcionais ficam por padrão em `tmp/r1-extension-e2e/`, fora da fonte documental. Exit não zero significa falha; `result.json` só é publicado após todas as asserções. Tokens de fixture são passados à CLI em memória; senha e tokens são removidos da saída antes de persistir os logs e não fazem parte dos resultados. O estado efêmero é removido reiniciando o backend após a verificação.

Os cenários 04/05 executam a matriz visual nas três larguras e dois temas e a navegação do Swagger servido por HTTP local na porta 8775. Antes de rodar, regenere o Swagger pelo helper da skill e sirva somente docs por HTTP em loopback. A inspeção visual das capturas pelo agente e as suítes de integração/tipos/build/lint permanecem verificações distintas; a cobertura funcional é representativa, sem exercitar toda manutenção pela UI.
