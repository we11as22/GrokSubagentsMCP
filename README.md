# Grok Subagents MCP

Три локальные роли Grok для Codex App. **Dev** правит файлы в назначенном checkout, **Review** проверяет изменения, **Advisor** даёт второе мнение. Codex ведёт задачу и запускает проверки. По умолчанию все три роли используют Grok 4.7 High с контекстом 500k.

## Установка с нуля

Для macOS или Linux нужны локальный Codex, Git, Node.js **22.13+**, Python **3.11+** и аккаунт Cursor с доступом к выбранной модели. Команда `npm ci` устанавливает Grok Agent SDK вместе с его CLI `agent-sdk`. Отдельно устанавливать `cursor-agent` не нужно.

1. Скачайте репозиторий, установите зависимости и подготовьте локальную конфигурацию.

   ```sh
   git clone https://github.com/we11as22/GrokSubagentsMCP.git
   cd GrokSubagentsMCP
   npm ci
   python3 install-codex.py --marketplace
   ```

2. Войдите в Cursor через браузер. SDK сохранит личный ключ в приватной папке проекта.

   ```sh
   AGENT_SERVE_CONFIG_DIR="$PWD/.state/sdk-login" ./node_modules/.bin/agent-sdk login
   ```

3. В `config.local.json` проверьте `roots`, то есть родительские каталоги рабочих папок. По умолчанию это `~/projects` и worktree Codex. Для чата без проекта передайте Grok рабочую папку задачи из этих каталогов. Выставьте `"enabled": true` и оставьте сервис запущенным.

   ```sh
   npm start
   ```

4. В другом терминале добавьте Marketplace из GitHub и установите плагин.

   ```sh
   codex plugin marketplace add we11as22/GrokSubagentsMCP --sparse .agents/plugins --sparse plugins/grok-team
   codex plugin add grok-team@grok-subagents
   ```

   Откройте новый локальный чат Codex в рабочем репозитории и попросите «Позови Grok Review на этот diff» или «Попроси Grok Advisor проверить моё решение».

Плагин обновляется командой `codex plugin marketplace upgrade grok-subagents`. Для обновления локального сервиса в его checkout выполните `git pull --ff-only` и `npm ci`, затем перезапустите `npm start`. Cursor-сессии и локальные конфиги остаются в checkout.

## Модели

Общий профиль задаёт [`models.json`](models.json). Для своей машины создайте `models.local.json`. В секции `default` задаются общие поля, в `roles.dev`, `roles.review` или `roles.advisor` — переопределения для отдельных ролей.

```json
{
  "roles": {
    "review": { "context": "256k" }
  }
}
```

Когда новая модель станет доступна в вашем Cursor SDK, укажите её ID и перезапустите сервис. Поля `context`, `reasoningEffort` и `fast` принимают `null`, если соответствующий параметр должен выбрать сам SDK.

Проверьте выбранные модели и параметры в каталоге вашего аккаунта командой `npm run check:models`. Для проверки нужен доступ к Cursor. Она не запускает модельный ход.

## Чаты и MCP

Для ревью ведущий выбирает конкретный Git-diff и передаёт его Grok. Структурированные замечания можно запросить отдельно, например для передачи в следующий шаг.

Codex заводит отдельный `scope` для каждой задачи. Внутри задачи можно запустить до трёх Dev на разных worktree одного репозитория. У `dev`, `dev2` и `dev3` свои разговоры и адреса для переписки. Участники могут прочитать сообщения в ходе, который запускает Codex.

Advisor подключается к содержательному брейнштормингу, важным решениям и тупикам из-за лишней сложности. Review помогает там, где независимая проверка может изменить решение по diff.

Краткие входы в код — [сервер SDK](serve.mjs), [модели и права ролей](lib/roles.mjs), [схема MCP-инструмента](lib/tool.mjs) и [состояние задач](lib/team.mjs). Действия MCP, обмен сообщениями и переход с прямой регистрации описаны в [архитектуре](docs/architecture.md).

`npm test` проверяет установщик и MCP с подставным исполнителем, без ключа Cursor и модельных вызовов.
