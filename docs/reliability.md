# CI, надзор и восстановление ShiftLens

Эти инструменты предназначены для отдельной production-копии, описанной в [инструкции удалённого показа](remote-jury.md). CI ничего не развёртывает. Supervisor запускается владельцем после отдельной проверки. Публичный домен, SQLite, политика ngrok и учётные записи остаются прежними.

## CI

[Workflow CI](../.github/workflows/ci.yml) запускается для PR, изменений в `main` и вручную. Матрица использует Ubuntu 24.04 и Windows Server 2025 с Node.js 24. В каждой задаче выполняются `npm ci`, lint, typecheck, тесты и production build. В Windows после сборки запускается отдельная проверка supervisor. База CI находится во временном каталоге раннера, `TZ=UTC`, обращения к Ollama отключены. Тесты создают свои временные БД. Job не требует GPU, секретов проекта или соединения с хостом жюри.

## Что проверяет supervisor

| Компонент | Сигнал | Действие |
| --- | --- | --- |
| Next.js | На loopback запрос без заголовка туннеля должен вернуть `403` с ответом защиты ShiftLens. Для собственного процесса дополнительно проверяются PID слушателя, вход с доверенным заголовком, форма и HSTS. | После трёх неудачных проверок перезапускает свой процесс. При занятом чужим процессом порте оставляет его в покое. |
| Ollama | Локальный `/api/tags` и наличие `qwen3.5:9b`. | При исправном сервисе без модели пишет `model-missing` и ждёт. При сбое восстанавливает свой `ollama serve`. Если уже запущен внешний Ollama или его приложение, оставляет управление владельцу. |
| ngrok | Наличие локального процесса отдельно от HTTPS-проверки публичного `/api/monitoring?session=1`. Исправный защищённый маршрут возвращает `401` с заголовками приложения. | Запуск и перезапуск возможны после восстановления принадлежащего supervisor Next.js. Наличие внешнего процесса ngrok блокирует запуск второго. |

Supervisor проверяет локальные компоненты каждые 15 секунд. Публичный адрес опрашивается каждые пять минут и при исчезновении агента. Постоянная проверка с таким интервалом даёт примерно 8 640 запросов за 30 дней, плюс внеплановые проверки и запросы жюри. Для тарифа с лимитом нужно учитывать оба источника нагрузки. [Квоты ngrok Free](https://ngrok.com/docs/pricing-limits/free-plan-limits)

После старта у процесса есть 45 секунд на запуск. Три последовательных отказа разрешают восстановление. Задержка после попытки растёт от 30 секунд и ограничена сверху. После пяти попыток supervisor прекращает перезапуски до трёх успешных проверок или вмешательства владельца. Ошибка Next.js не перезапускает остальные компоненты.

Эксклюзивный файловый lock исключает второй supervisor с тем же каталогом. Скрипт управляет только запущенными им процессами. Не перенимает процессы по PID или имени. Секрет ingress передаётся дочернему Next.js в окружении. Для локальной проверки с секретом требуется совпадение PID сокета с PID этого процесса. Локальные и публичные пробы запрещают редиректы. Если при работе изменился профиль Phase 9 или исчез файл БД, новые запуски Next.js и ngrok блокируются. В stdout дочерних процессов supervisor ничего не сохраняет. В журнале только время UTC, имена компонентов, статусы и попытки.

## Ручная установка после проверки

Выполняйте команды из корня проверенной ветки под той же стандартной учётной записью Windows, владельцем текущей release-копии, настроек ngrok и Ollama. Пути должны быть доступны этой учётной записи. Примеры рассчитаны на прежние порты `127.0.0.1:3049` и `127.0.0.1:11434`.

```powershell
$release = (Resolve-Path -LiteralPath '.artifacts/remote-jury-release').Path
$origin = 'https://suspend-hyperlink-vastly.ngrok-free.dev'
$ops = Join-Path $release '.runtime\supervisor-tools'
New-Item -ItemType Directory -Path $ops -Force | Out-Null
Copy-Item -LiteralPath 'scripts/supervise-remote-jury.ps1','scripts/supervisor-core.ps1','scripts/supervisor-health.ps1' -Destination $ops
$supervisor = Join-Path $ops 'supervise-remote-jury.ps1'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $supervisor -ReleaseDirectory $release -Origin $origin -DryRun
```

Для нестандартного местоположения основного ngrok v3 добавьте `-NgrokConfig` с путём к его существующему файлу. При штатном ручном запуске `-DryRun` покажет `next=protected`, `ollama=healthy`, наличие процесса ngrok и `tunnel=healthy`. Он выполняет пробы и не запускает, не останавливает и не записывает процессы. Если профиль отличается от Phase 9, проверьте файлы и точный домен. Supervisor не генерирует конфигурацию или секрет.

Для передачи управления согласуйте окно обслуживания и сделайте резервную копию. В своих терминалах остановите прежний ngrok, затем прежний Next.js. При желании передать и Ollama завершите его штатным способом в своём сеансе Windows. Для запуска supervisor на переднем плане повторите команду без `-DryRun`. Это запуск тех же production-файлов с тем же SQLite и политикой. После восстановления проверьте HTTPS-вход и доступность анализа.

### Запуск по входу в Windows

Вместо запуска на переднем плане можно зарегистрировать задачу. Файлы уже должны быть скопированы по инструкции выше. Существующую задачу с таким именем сначала проверьте. Команда регистрации не использует `-Force`.

```powershell
$task = 'ShiftLens Jury Supervisor'
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute (Get-Command powershell.exe).Source -WorkingDirectory $release `
    -Argument ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -ReleaseDirectory "{1}" -Origin "{2}"' -f $supervisor, $release, $origin)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $owner
$principal = New-ScheduledTaskPrincipal -UserId $owner -LogonType Interactive -RunLevel Limited
$options = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $options
# После остановки прежних экземпляров в согласованное окно:
Start-ScheduledTask -TaskName $task
```

Если при `-DryRun` требовался `-NgrokConfig`, добавьте тот же аргумент с локальным путём в действие задачи. Задача работает в сеансе существующего пользователя после входа. Пароль Windows для неё не сохраняется. Параметр `-ExecutionPolicy` действует на запущенный процесс PowerShell. [Принципалы Task Scheduler](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtaskprincipal)

### Остановка и откат

Используйте файл запроса остановки. Supervisor завершит только свои дочерние процессы и освободит lock. В режиме с Task Scheduler сначала отключите повторный запуск:

```powershell
Disable-ScheduledTask -TaskName $task | Out-Null
$state = Join-Path $release '.runtime\supervisor'
New-Item -ItemType Directory -Path $state -Force | Out-Null
New-Item -ItemType File -Path (Join-Path $state 'stop.request') -Force | Out-Null
$lockPath = Join-Path $state 'supervisor.lock'
$deadline = (Get-Date).AddMinutes(2)
do {
    $held = $false
    if (Test-Path -LiteralPath $lockPath) {
        try { [IO.File]::Open($lockPath, 'Open', 'ReadWrite', 'None').Dispose() }
        catch [IO.IOException] { $held = $true }
    }
    $running = $held -or (Get-ScheduledTask -TaskName $task).State -eq 'Running'
    if ((Get-Date) -gt $deadline) { throw 'Still running. Check the supervisor log before unregistering.' }
    if ($running) { Start-Sleep -Seconds 2 }
} while ($running)
Unregister-ScheduledTask -TaskName $task -Confirm:$false
```

Для запуска на переднем плане достаточно создать `stop.request` в другом терминале и дождаться окончания. Журнал находится в `.runtime/supervisor/supervisor.log` рядом с тремя архивами до 128 КиБ каждый. Для отката к ручному запуску используйте [команды Phase 9](remote-jury.md#2-создать-аккаунты-и-запустить-shiftlens) с тем же доменом, файлом БД и уже существующими конфигурациями. Повторная инициализация пользователей не требуется. Если существующие файлы политики отсутствуют, остановитесь до запуска туннеля. Для повторного включения supervisor удалите только `stop.request` после проверки, что текущий экземпляр остановлен.

## Резервные копии SQLite и восстановление

Скрипт использует SQLite Online Backup через `node:sqlite`. Он читает согласованное состояние, включая зафиксированные изменения из WAL, и создаёт отдельный файл. Перед публикацией проверяет `integrity_check`, `foreign_key_check`, поддерживаемую версию и наличие обязательных таблиц ShiftLens. Незавершённый файл и копии, не прошедшие проверку, не будут опубликованы. Очистка старых копий удаляет только файлы с форматом имени этого скрипта в указанном каталоге. [API SQLite в Node.js 24](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html)

Из корня проверенной ветки выполните команды. Резервные копии содержат состояние приложения, включая хеши паролей и сеансов. Храните их на закрытом локальном диске с ACL владельца. Для атомарного создания имени без перезаписи нужен локальный NTFS или другая файловая система с поддержкой жёстких ссылок.

```powershell
$backupDirectory = Join-Path $release '.runtime\backups'
$source = Join-Path $release '.runtime\remote-jury.sqlite'
node scripts/sqlite-backup.mjs backup $source $backupDirectory 14
# Выберите конкретное имя, напечатанное успешной командой backup.
$backup = Join-Path $backupDirectory (Read-Host 'Verified backup filename')
node scripts/sqlite-backup.mjs verify $backup
$restored = Join-Path $release ('.runtime\restored-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.sqlite')
node scripts/sqlite-backup.mjs restore $backup $restored
node scripts/sqlite-backup.mjs verify $restored
```

На каждом шаге проверьте код возврата. При восстановлении целевой файл и его sidecar-файлы должны отсутствовать. Откройте восстановленную копию в изолированной локальной установке на другом порту и проверьте вход, решения и аудит. Перед возвратом копии в показ согласуйте окно обслуживания. Для временного ручного восстановления укажите новый файл через `SHIFTLENS_DB_PATH` и сохраните исходную БД для отката. Учтите, что снимок содержит сеансы на момент копирования, включая те, что были отозваны позднее. Перед возвратом более старого состояния в публичный доступ проверьте учётные записи и прекратите сеансы, которые больше не должны действовать.

При прерывании резервного копирования может остаться `.shiftlens-backup.lock`. Снимайте его вручную только после проверки, что ни один процесс копирования не работает. Незавершённый `.shiftlens-partial-*.sqlite` нельзя выбирать для восстановления. Политика ngrok, содержимое CSV и состояние эмулятора в копию SQLite не входят.

## Проверка и границы

- В изолированной копии на Windows с Node.js 24 прошли `npm ci`, lint, typecheck, **140 тестов** и production build. SQLite восстановлена в новый временный файл. Проверка покрывает данные WAL, пароль и сеанс тестового аккаунта, анализ, решение, аудит, отсечение старых копий и отказ при нарушении целостности или попытке перезаписи.
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-supervisor.ps1` использует собранный Next.js на отдельном свободном порту и локальные имитаторы Ollama и туннеля. Подтверждены восстановление после контролируемого сбоя, сохранение других процессов, защита от дублей, backoff, лимит попыток, проверка конфигурации и ротация журнала. Имитаторы не требуют ngrok или Ollama.
- Матрица GitHub Actions ещё не запускалась. Ubuntu локально недоступна. Задача Windows на хосте жюри не зарегистрирована. Задача с интерактивным входом ждёт входа владельца после перезагрузки. При аварийном завершении supervisor сохранившиеся процессы считаются внешними. Для передачи управления владелец проверяет их и останавливает отдельно. Если интернет недоступен, проверка HTTPS не отличит сетевой сбой от проблемы ngrok. Лимит восстановления сдерживает перезапуски.
- Хост, питание, интернет и туннель остаются едиными точками отказа. Проигрывание S01 и лимиты запросов находятся в памяти процесса. Перезапуск Next.js прерывает активное воспроизведение и SSE-соединения. Резервные копии создаются отдельной командой. Проверяйте свободное место, целостность и ACL хранилища.
