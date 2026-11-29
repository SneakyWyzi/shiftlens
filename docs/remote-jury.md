# Удалённый показ для жюри через ngrok

Этот запуск предназначен для краткосрочной оценки прототипа на синтетических данных кейса. Жюри открывает постоянный HTTPS-адрес ngrok и входит по паролю. ShiftLens и Ollama работают на компьютере владельца. Публикуется только веб-интерфейс ShiftLens. [Данные кейса](../data/README.txt) · [Модель безопасности](security.md)

## 1. Подготовить ngrok и копию приложения

- Установите актуальный агент ngrok и выполните привязку аккаунта по инструкции в личном кабинете. Токен вводится только локально. Проверьте `ngrok version` и `ngrok config check`. Для этой инструкции нужен конфигурационный файл агента версии 3. Место установки показывает `ngrok config check`. [Настройка агента](https://dashboard.ngrok.com/get-started/setup/windows) · [Формат конфигурации v3](https://ngrok.com/docs/gateway/agent/config/v3)
- В разделе [Domains](https://dashboard.ngrok.com/domains) найдите **назначенный аккаунту постоянный домен**. Его нужно использовать во всех запусках. Проверьте условия публикации данных кейса перед открытием доступа.
- Убедитесь, что Ollama слушает `127.0.0.1:11434`, а `ollama list` показывает `qwen3.5:9b`. При необходимости установите Ollama вручную и выполните `ollama pull qwen3.5:9b`. Входящие правила брандмауэра для Ollama или ShiftLens не нужны.

Из корня рабочего репозитория в PowerShell:

```powershell
$release = Join-Path (Get-Location) '.artifacts\remote-jury-release'
if (Test-Path -LiteralPath $release) { throw 'Каталог копии уже существует. Используйте его или выберите новый путь.' }
New-Item -ItemType Directory -Path $release | Out-Null
$archive = Join-Path $release 'source.zip'
git archive --format=zip --output=$archive HEAD
if ($LASTEXITCODE -ne 0) { throw 'Не удалось создать архив исходников.' }
Expand-Archive -LiteralPath $archive -DestinationPath $release
```

Если изменения Phase 9 пока в рабочем дереве, перенесите их из корня репозитория в копию:

```powershell
Copy-Item -LiteralPath 'src/features/auth/request-policy.ts' -Destination (Join-Path $release 'src/features/auth')
Copy-Item -LiteralPath 'scripts/prepare-remote-jury.mjs' -Destination (Join-Path $release 'scripts')
```

Затем установите зависимости и соберите приложение только в этой копии:

```powershell
Set-Location -LiteralPath $release
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Не удалось установить зависимости.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать приложение.' }
```

Архив из Git не содержит рабочих `.env.local`, `.runtime` и аккаунтов. Держите копию в закрытом каталоге профиля Windows. По возможности используйте отдельную стандартную учётную запись Windows и разместите копию в её профиле. Отдельный файл SQLite сам по себе не изолирует процессы, запущенные под одним пользователем.

## 2. Создать аккаунты и запустить ShiftLens

В терминале из отдельной копии выполните команды для новой базы. Имена ниже приведены для примера. CLI запрашивает пароли без вывода на экран. Для команд `create` подтвердите администратора, созданного через `bootstrap`. Передайте жюри учётные данные мастера и руководителя через закрытое поле заявки.

```powershell
$env:SHIFTLENS_DB_PATH = '.runtime/remote-jury.sqlite'
npm.cmd run users -- bootstrap demo-admin 'Администратор показа'
npm.cmd run users -- create demo-master master 'Мастер жюри'
npm.cmd run users -- create demo-manager manager 'Руководитель жюри'
```

Настройте тот же терминал и оставьте сервер в нём работать:

```powershell
$env:SHIFTLENS_HTTPS_ORIGIN = Read-Host 'Назначенный HTTPS-адрес ngrok без завершающего слеша'
node scripts/prepare-remote-jury.mjs $env:SHIFTLENS_HTTPS_ORIGIN
if ($LASTEXITCODE -ne 0) { throw 'Не удалось подготовить профиль ngrok.' }
$policy = Get-Content -Raw -LiteralPath '.runtime/remote-jury-ngrok-policy.json' | ConvertFrom-Json
$env:SHIFTLENS_HTTPS_INGRESS_TOKEN = $policy.on_http_request[1].actions[1].config.headers.'x-shiftlens-ingress'
if ($env:SHIFTLENS_HTTPS_INGRESS_TOKEN -cnotmatch '^[0-9a-f]{64}$') { throw 'Некорректный секрет входящего прокси.' }
Remove-Variable policy
$env:SHIFTLENS_HTTP_DEMO = '0'
$env:SHIFTLENS_AI_DISABLED = '0'
$env:OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
$env:OLLAMA_MODEL = 'qwen3.5:9b'
npm.cmd run start -- --port 3049
```

Секрет создаётся один раз для этой копии и хранится в закрытом файле `.runtime/remote-jury-ngrok-policy.json`. Его нельзя публиковать, выводить в консоль или передавать жюри. `3049` слушается только на `127.0.0.1`. Прямой запрос к странице входа через этот порт на данном профиле возвращает `403`.

## 3. Опубликовать HTTPS-адрес

После разрешения на публикацию откройте второй PowerShell в **той же отдельной копии**. Убедитесь, что для аккаунта выключен **Full Capture** в Traffic Inspector и не настроен экспорт чувствительных заголовков. [Что видит ngrok](https://ngrok.com/docs/gateway/security-dev-productivity/what-data-ngrok-can-see)

```powershell
$origin = Read-Host 'Тот же назначенный HTTPS-адрес ngrok'
node scripts/prepare-remote-jury.mjs $origin
if ($LASTEXITCODE -ne 0) { throw 'Домен отличается или конфигурация повреждена.' }
$ngrokConfig = Join-Path $env:LOCALAPPDATA 'ngrok\ngrok.yml'
# Microsoft Store может хранить файл в перенаправленном каталоге профиля.
if (!(Test-Path -LiteralPath $ngrokConfig)) {
    $ngrokConfig = Join-Path $env:LOCALAPPDATA 'Packages\ngrok.ngrok_1g87z0zv29zzc\LocalCache\Local\ngrok\ngrok.yml'
}
if (!(Test-Path -LiteralPath $ngrokConfig)) { throw 'Укажите путь к настроенному ngrok.yml.' }
$agentConfig = (Resolve-Path -LiteralPath '.runtime/remote-jury-ngrok-agent.json').Path
ngrok config check "--config=$ngrokConfig"
if ($LASTEXITCODE -ne 0) { throw 'Проверьте конфигурацию и привязку аккаунта ngrok.' }
ngrok config check "--config=$agentConfig"
if ($LASTEXITCODE -ne 0) { throw 'Проверьте конфигурацию отключения инспекции.' }
ngrok http 127.0.0.1:3049 "--url=$origin" --inspect=false "--config=$ngrokConfig" "--config=$agentConfig" --traffic-policy-file=.runtime/remote-jury-ngrok-policy.json
```

Политика ngrok требует HTTPS и точный домен. Она удаляет входящие заголовки, которыми клиент мог бы выдать себя за доверенный прокси, и ставит собственное подтверждение. ShiftLens проверяет подтверждение, `Host`, HTTPS и `Origin` для операций записи. У ngrok выключены локальный интерфейс инспекции и захват HTTP агентом. В облаке ngrok завершает TLS и технически может прочитать трафик. [Команды агента](https://ngrok.com/docs/gateway/agent/cli) · [Заголовки туннеля](https://ngrok.com/docs/gateway/endpoints/http#upstream-headers)

## 4. Проверить адрес до отправки

Откройте точный HTTPS-адрес в новом профиле и, если бесплатный ngrok показывает предупреждение, нажмите **Visit**. Проверьте желательно с другого подключения, например с телефона через мобильную сеть. Ссылку в заявку отправляйте только после проверки, поскольку её нельзя будет изменить.

1. Откройте страницу входа и проверьте загрузку стилей. Без входа `/api/stop-analysis` и `/api/monitoring` должны отвергать запросы. `.env.local`, `.runtime/remote-jury.sqlite` и `/api/tunnels` не должны выдавать содержимое.
2. Войдите как мастер. Проверьте защищённый cookie `__Host-shiftlens_session` (`Secure`, `HttpOnly`, `SameSite=Strict`). В S01 OEE должен быть 76%. Запросите настоящий анализ остановки 09:40–10:10 через LLM. Подтвердите или исправьте причину, затем проверьте историю после обновления страницы. Для жюри можно использовать S01-D2 для контрольного сохранения, оставив S01-D0 для их разбора.
3. Войдите отдельным профилем как руководитель. Откройте аналитику и историю решения. Запрос на изменение решения должен возвращать `403`. Запрос записи с посторонним `Origin` также должен возвращать `403`.
4. Как мастер откройте мониторинг, запустите эмулятор, проверьте поток SSE, паузу, перемотку и завершение. В S10 ожидаются покрытие 77,8% и недоступный OEE полной смены. Проверьте выход из аккаунта. [Сценарии для жюри](jury-guide.md)

На Free документированы лимиты 20 000 HTTP-запросов и 1 ГБ исходящего трафика в месяц, а также 4 000 запросов в минуту. Проверьте остатки в кабинете. Платный тариф снимает предупреждение браузера и даёт другие лимиты. Необходимость перехода зависит от проверки и нагрузки. ShiftLens допускает один одновременный запрос анализа. Приложение ограничивает запрос модели 60 секундами на попытку и выполняет максимум один повтор при некорректном ответе. Первый запрос может быть дольше из-за загрузки модели. [Лимиты Free](https://ngrok.com/docs/pricing-limits/free-plan-limits) · [Потребление ресурсов моделей](../README.md)

## 5. Поддержать работу и закрыть показ

- Подключите компьютер к электропитанию. В Windows вручную проверьте время перехода в сон от сети в разделе «Система → Питание и батарея → Экран и спящий режим». Экран можно выключать. Не закрывайте крышку ноутбука, если это усыпляет устройство. Схема зависит от работы ПК, интернета и ngrok.
- Оставьте Ollama, Next.js и ngrok запущенными. Проверяйте публичную страницу входа из чистой вкладки, после входа проверяйте статус ИИ. Используйте «Диспетчер задач» и `ollama ps` для наблюдения за нагрузкой. Контролируйте расход трафика в кабинете ngrok.
- После перезапуска запустите тот же каталог, файл БД и тот же `--url`. Решения сохраняются в SQLite. Активная симуляция после перезапуска приложения начинается заново.
- После оценки остановите ngrok через `Ctrl+C`. В копии с `SHIFTLENS_DB_PATH=.runtime/remote-jury.sqlite` выполните `npm.cmd run users -- disable <имя>` для каждого аккаунта жюри, подставив его имя. Отключение отзывает сессии. Административный пароль остаётся у владельца.
