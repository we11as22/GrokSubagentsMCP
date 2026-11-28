# Grok Subagents MCP

Три локальные роли Grok для Codex App. **Dev** правит файлы в назначенном checkout, **Review** проверяет изменения, **Advisor** даёт второе мнение. Codex ведёт задачу и запускает проверки. По умолчанию все три роли используют Grok 4.7 High.

## Установка с нуля

Для macOS или Linux нужны локальный Codex, Git, Node.js **22.13+**, Python **3.11+** и аккаунт Cursor с доступом к выбранной модели. Команда `npm ci` устанавливает Grok Agent SDK вместе с его CLI `agent-sdk`. Отдельно устанавливать `cursor-agent` не нужно.

1. Скачайте репозиторий, установите зависимости и подготовьте локальную конфигурацию.

   ```sh
   git clone https://github.com/we11as22/GrokSubagentsMCP.git
   cd GrokSubagentsMCP
   npm ci
   python3 install-codex.py
   ```

2. Войдите в Cursor через браузер. SDK сохранит личный ключ в приватной папке проекта.

   ```sh
   AGENT_SERVE_CONFIG_DIR="$PWD/.state/sdk-login" ./node_modules/.bin/agent-sdk login
   ```

3. В `config.local.json` проверьте `roots`, то есть родительские каталоги рабочих репозиториев. По умолчанию это `~/projects` и worktree Codex. Выставьте `"enabled": true` и оставьте сервис запущенным.

   ```sh
   npm start
   ```

4. В другом терминале, из того же каталога, подключите профили к Codex.

   ```sh
   python3 install-codex.py --enable
   ```

   Установщик проверит все три локальных MCP. Откройте новый локальный чат Codex в рабочем репозитории и попросите «Позови Grok Review на этот diff» или «Попроси Grok Advisor проверить моё решение».

## Модели

Общий профиль задаёт [`models.json`](models.json). Для своей машины создайте `models.local.json`. В секции `default` задаются общие поля, в `roles.dev`, `roles.review` или `roles.advisor` — переопределения для отдельных ролей.

```json
{
  "roles": {
    "review": { "id": "grok-4.7", "reasoningEffort": "high", "fast": false }
  }
}
```

Когда новая модель станет доступна в вашем Cursor SDK, укажите её ID и перезапустите сервис. Поля `reasoningEffort` и `fast` принимают `null`, если соответствующий параметр должен выбрать сам SDK.

## Чаты и MCP

Codex заводит отдельный `scope` для каждой задачи. Один и тот же `scope` продолжает разговор с нужной ролью. Другой `scope` получает свои сессии и переписку, даже в том же репозитории. Grok-агенты могут оставлять сообщения друг другу, а следующий ход запускает Codex.

Краткие входы в код — [сервер SDK](serve.mjs), [модели и права ролей](lib/roles.mjs), [схема MCP-инструмента](lib/tool.mjs) и [состояние задач](lib/team.mjs). Описание действий MCP, обмена сообщениями и варианта установки через локальный Marketplace находится в [архитектуре](docs/architecture.md).

`npm test` проверяет установщик и MCP с подставным исполнителем, без ключа Cursor и модельных вызовов.
