# Финальный выпуск ShiftLens

## Развёртывание и приёмка

Финальный выпуск принят 30 ноября 2026 года. На [прежнем публичном HTTPS-адресе](https://suspend-hyperlink-vastly.ngrok-free.dev) работает приложение ревизии [`b7e087db6dfa097b148796d25d24e3e0b3e04a42`](https://github.com/SneakyWyzi/shiftlens/commit/b7e087db6dfa097b148796d25d24e3e0b3e04a42). Дерево `4a1792c1b04ca251c6881fcd90b84be48c2beb0d` совпало с деревом проверенного кандидата. Правка Markdown будет опубликована отдельным коммитом документации. Указанный SHA идентифицирует запущенную сборку.

| Проверка | Результат |
| --- | --- |
| CI релиза | Ubuntu и Windows прошли по **188 тестов**. Также прошли ESLint, TypeScript, production build и проверка исходных CSV. [GitHub Actions](https://github.com/SneakyWyzi/shiftlens/actions/runs/46460426989) |
| Переключение | От подтверждённого выхода старого туннеля до первого успешного HTTPS-ответа прошло **41,47 с**. Предыдущая попытка завершилась проверенным откатом к Phase 9. |
| SQLite | После остановки записи сделан Online Backup рабочей v2. Снимок восстановлен в отдельный файл и мигрирован в v3. Проверены все исходные строки, девять таблиц, целостность и внешние ключи. Контрольная копия v3 и прежняя v2 сохранены. |
| Публичный HTTPS | Оба существующих аккаунта прошли вход, проверку прав и выход с отзывом сессии. Проверены защищённые cookie, ingress и запрет чужого Origin. |
| Онлайн-функции | S01 подтвердила 76% OEE, 1 368 годных, недовыпуск 132 и 50 мин простоя. S10 подтвердила 77,8% покрытия, 100 мин без сигнала, 38 мин простоя и недоступный полносменный OEE. Проверены страницы импорта и аналитики, выгрузки CSV и JSON, снимок эмулятора по SSE и доступность модели. |
| Supervisor | Task Scheduler запустил один supervisor для Next.js и ngrok. Проверены владение процессами, эксклюзивная блокировка, ограниченный журнал и доступность туннеля. Прежняя Ollama работает отдельно. |

Триггер `AtLogOn` требует входа в Windows под владельцем задачи. Автоматическое восстановление после полной перезагрузки пока не проверялось.

## Причина падений CI

В [прогоне Phase 14](https://github.com/SneakyWyzi/shiftlens/actions/runs/46449373396) с LF тесты расследования дописывали строки с CRLF. CSV-парсер определял LF по заголовку и оставлял CR в конце числовых полей. В Windows тесты импорта добавляли LF к строкам CRLF. Их сборщик делил записи по физическим строкам и создавал неверные границы CSV. Одни и те же повреждённые пакеты использовались при проверке реестра, конфликтов, восстановления и отката транзакции.

Точная ревизия Phase 14 дала 184/186 с LF и 179/186 с CRLF на локальном Windows, как и два задания GitHub Actions. Исправление собирает тестовые записи по логическим границам CSV с единым LF. Отдельные тесты передают валидные LF и CRLF в production-парсер и проверяют, что оба исходных переноса внутри текста и экранированные кавычки сохраняются. Рабочий валидатор и файлы соревнования остались прежними.

## Проверенное окружение

| Проверка | Результат изолированной подготовки |
| --- | --- |
| Windows, Node.js 24.21.0, отдельная копия кандидата | Установка из lockfile, ESLint, TypeScript и production build прошли. 188/188 тестов с LF и 188/188 с CRLF. |
| Chrome, временная БД | S01 показал 76% OEE, 1 368 годных, 132 недовыпуска и 50 мин простоев. Подтверждение и переклассификация перенесли 30 мин. S10 показал 77,8% покрытия, 100 мин неизвестного сигнала, 38 мин простоя и недоступный OEE. Эмулятор сверил 741 событие. Проверены роли, импорт учебного пакета, защита от дубля и оба формата выгрузки после перезапуска. |
| Локальный TLS, временное подтверждение ingress | Проверены защищённый cookie, запрет прямого доступа и чужого Origin, истечение и отзыв сессии. |
| SQLite и Windows supervisor | Проверены миграция и восстановление синтетической БД, запуск обеих сборок и сохранение версий v2 и v3. Изолированный тест supervisor прошёл. |

## Воспроизведение сборки

Для воспроизведения текущего релиза используйте развёрнутый SHA приложения из раздела приёмки. Для нового выпуска проверьте дерево и оба задания CI на выпускаемом коммите. Собирайте в отдельном каталоге.

```powershell
$rev = Read-Host 'Полный SHA проверенного релиза'
if ($rev -cnotmatch '^[0-9a-f]{40}$') { throw 'Требуется полный SHA коммита.' }
$root = (Get-Location).Path
$release = Join-Path $root ".artifacts\final-release-$rev"
$archive = "$release.tar"
if ((Test-Path -LiteralPath $release) -or (Test-Path -LiteralPath $archive)) { throw 'Подготовьте новый каталог выпуска.' }
git -c core.autocrlf=false archive --format=tar -o $archive $rev
if ($LASTEXITCODE) { throw 'Не удалось создать архив коммита.' }
New-Item -ItemType Directory -Path $release | Out-Null
tar.exe -xf $archive -C $release
if ($LASTEXITCODE) { throw 'Не удалось распаковать архив.' }
Push-Location -LiteralPath $release
try {
    foreach ($step in @('ci','lint','typecheck','test','build')) {
        if ($step -eq 'ci') { npm.cmd ci }
        elseif ($step -eq 'test') { npm.cmd test }
        else { npm.cmd run $step }
        if ($LASTEXITCODE) { throw "Не пройден этап $step." }
    }
    node scripts/check-canonical-data.mjs
    if ($LASTEXITCODE) { throw 'Нарушена целостность исходных CSV.' }
    Get-FileHash -Algorithm SHA256 -LiteralPath $archive,'package-lock.json','.next/BUILD_ID'
} finally { Pop-Location }
```

Запишите SHA коммита, версии Node.js и npm, хеш архива, хеш lockfile и идентификатор сборки. Архив содержит исходники. Идентификатор Next.js привязывает проверки к конкретной сборке.

## Проверка реальной модели

Qwen3.5:9b прошла **5 из 5** сценариев при последовательных запросах через приложение на отдельной БД. Использовалась штатная Ollama в согласованное окно с приоритетом запросов жюри. Все ответы прошли проверку схемы и ссылок на исходные записи.

| Остановка | Фактический результат | Записи | Время API |
| --- | --- | --- | ---: |
| `S01-D0` | `consistent`, `breakdown` | `S01-A0`, `S01-N0` | 49,69 с |
| `S01-D2` | `consistent`, `material_wait` | `S01-A2`, `S01-N2` | 6,12 с |
| `S04-D2` | `conflicting`, категория `null`, уточняющий вопрос | `S04-A2`, `S04-N2` | 8,12 с |
| `S03-D2` | `insufficient`, категория `null`, уточняющий вопрос | `S03-A2`, `S03-N2` | 7,61 с |
| `DEMO15-STOP-2`, [учебный импорт](../examples/shift-import/README.md) | `consistent`, `breakdown` | `DEMO15-A1`, `DEMO15-N1` | 5,90 с |

В первом запросе загрузка модели заняла 43,97 с. Тестовая правка `S01-D0` перенесла 30 мин из поломок в переналадку и добавила ревизию аудита. OEE остался 76%, общий простой — 50 мин. На публичном экземпляре отдельно проверена доступность модели через API. [Предыдущие измерения моделей](ai-evaluation.md)

## Выбор исполняемого файла ngrok

При запуске через Task Scheduler поиск `Get-Command ngrok.exe` возвращал два пути. Supervisor приводил массив к одной строке и получал от Windows ошибку «Не удается найти указанный файл». Ошибка воспроизвелась в отдельной задаче даже на команде `version`.

Рабочая задача добавляет в `PATH` своего процесса закрытый каталог с побайтно проверенной копией установленного бинарника, исключает конфликтующие каталоги из этого `PATH` и проверяет единственный результат поиска перед запуском штатного supervisor. Сначала выбор проверен в отдельной задаче с `--help` без открытия туннеля. Затем тот же способ прошёл публичную приёмку и проверку владения обоими процессами. Профиль ingress и домен сохранены.

## Переключение в согласованное окно

1. Нужны зелёный CI точного SHA, проверка модели, согласованное окно и владелец Windows-сеанса. Используйте существующий домен, профиль и учётные записи. Не запускайте генератор политики или команду создания пользователей.
2. Определите владельца слушателей `3049`, `11434` и процесса ngrok. Используйте `Get-NetTCPConnection -State Listen -LocalPort 3049,11434` и свои терминалы. PID сам по себе не подтверждает принадлежность процесса. Остановитесь, если владельца определить нельзя. Проверьте, что заполнены переменные ниже в терминале владельца, не выводя результат разбора профиля.

```powershell
$old = Join-Path $root '.artifacts\remote-jury-release'
$origin = 'https://suspend-hyperlink-vastly.ngrok-free.dev'
$ngrokConfig = Join-Path $env:LOCALAPPDATA 'ngrok\ngrok.yml'
if (!(Test-Path -LiteralPath $ngrokConfig -PathType Leaf)) {
    $ngrokConfig = Join-Path $env:LOCALAPPDATA 'Packages\ngrok.ngrok_1g87z0zv29zzc\LocalCache\Local\ngrok\ngrok.yml'
}
if (!(Test-Path -LiteralPath $ngrokConfig -PathType Leaf)) { throw 'Укажите существующую конфигурацию ngrok.' }
. (Join-Path $release 'scripts\supervisor-health.ps1')
$previous = Read-RemoteJurySettings $old $origin
$dbTool = Join-Path $release 'scripts\sqlite-backup.mjs'
$safe = Join-Path $env:LOCALAPPDATA ('ShiftLens\recovery\' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))
function Get-ReleaseSchemaVersion([string]$Database) {
    $env:SHIFTLENS_SCHEMA_CHECK_FILE = $Database
    try {
        $version = @'
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.env.SHIFTLENS_SCHEMA_CHECK_FILE, { readOnly: true });
try { console.log(db.prepare("PRAGMA user_version").get().user_version); }
finally { db.close(); }
'@ | node --input-type=module
        if ($LASTEXITCODE) { throw 'Не удалось проверить версию схемы.' }
        return [int]$version
    } finally { Remove-Item Env:SHIFTLENS_SCHEMA_CHECK_FILE }
}
New-Item -ItemType Directory -Path $safe | Out-Null
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool backup $previous.Database (Join-Path $safe 'online-v2') 2
if ($LASTEXITCODE) { throw 'Начальная резервная копия не создана.' }
```

3. Для ручного запуска остановите ngrok в его терминале через `Ctrl+C`, дождитесь завершения активных запросов Next.js и остановите Next.js в его терминале. Сохраните Ollama. Если сервисами уже управляет supervisor, сначала проверьте его владельцев. При наличии задачи отключите её. Передайте `stop.request` по [процедуре остановки](reliability.md#остановка-и-откат) после завершения записей. Supervisor завершает только собственные дочерние процессы, включая Ollama, если сам её запускал. В таком случае сначала согласуйте способ сохранить доступность Ollama. При постороннем слушателе или процессе ngrok прекратите переключение и уточните владельца.
4. После остановки записи сделайте итоговую копию v2. Оригинал Phase 9 остаётся в прежнем каталоге. Восстановите снимок в новый файл и перенесите прежние файлы профиля побайтно.

```powershell
$sealed = Join-Path $safe 'final-v2'
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool backup $previous.Database $sealed 2
if ($LASTEXITCODE) { throw 'Не удалось сохранить итоговый снимок v2.' }
$v2 = (Get-ChildItem -LiteralPath $sealed -File -Filter 'shiftlens-*.sqlite' | Select-Object -First 1).FullName
if (!$v2) { throw 'Не найден снимок v2.' }
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool verify $v2
if ($LASTEXITCODE) { throw 'Снимок v2 не прошёл проверку.' }
if ((Get-ReleaseSchemaVersion $v2) -ne 2) { throw 'Ожидалась база Phase 9 с версией 2.' }
$runtime = Join-Path $release '.runtime'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
$candidateDb = Join-Path $runtime 'remote-jury.sqlite'
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool restore $v2 $candidateDb
if ($LASTEXITCODE) { throw 'Не удалось восстановить копию для релиза.' }
foreach ($field in @('Policy','Overlay')) {
    $target = Join-Path $runtime (Split-Path -Leaf $previous[$field])
    if (Test-Path -LiteralPath $target) { throw 'Конфигурация нового каталога уже существует.' }
    Copy-Item -LiteralPath $previous[$field] -Destination $target
}
$next = Read-RemoteJurySettings $release $origin
if ($next.PolicyHash -cne $previous.PolicyHash -or $next.OverlayHash -cne $previous.OverlayHash) { throw 'Хеши политики не совпали.' }
```

5. Запустите supervisor одним способом. Для запуска на переднем плане используйте команду ниже. Для запуска по входу в Windows используйте [настройки задачи](reliability.md#запуск-по-входу-в-windows) с теми же `$origin` и `-NgrokConfig`. Перед запуском убедитесь, что поиск ngrok однозначен в окружении задачи. На действующем хосте применяется [проверенный выбор бинарника](#выбор-исполняемого-файла-ngrok). Режим `AtLogOn / Interactive` требует входа того же пользователя после перезагрузки.

```powershell
$supervisor = Join-Path $release 'scripts\supervise-remote-jury.ps1'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $supervisor -ReleaseDirectory $release -Origin $origin -NgrokConfig $ngrokConfig
```

Supervisor управляет только запущенными им дочерними процессами. Живой внешний Ollama он наблюдает отдельно. При ручном запуске вместо supervisor передайте Next.js переменные из следующего блока и запустите ngrok во втором терминале с прежней конфигурацией. При переходе с ручного запуска на supervisor сначала освободите порт от своих Next.js и ngrok, чтобы supervisor смог взять управление.

```powershell
$env:SHIFTLENS_DB_PATH = $next.Database
$env:SHIFTLENS_HTTPS_ORIGIN = $origin
$env:SHIFTLENS_HTTPS_INGRESS_TOKEN = $next.Proof
$env:SHIFTLENS_HTTP_DEMO = '0'
$env:SHIFTLENS_AI_DISABLED = '0'
$env:OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
$env:OLLAMA_MODEL = 'qwen3.5:9b'
Set-Location -LiteralPath $next.Directory
node $next.Next start --hostname 127.0.0.1 --port 3049
```

Во втором терминале задайте те же `$release`, `$origin` и `$ngrokConfig` и выполните следующие команды. При откате передайте в `Read-RemoteJurySettings` каталог `$old`.

```powershell
. (Join-Path $release 'scripts\supervisor-health.ps1')
$next = Read-RemoteJurySettings $release $origin
ngrok http 127.0.0.1:3049 "--url=$origin" --inspect=false "--config=$ngrokConfig" "--config=$($next.Overlay)" "--traffic-policy-file=$($next.Policy)"
```

6. В журнале supervisor дождитесь `next health=healthy` и `ngrok tunnel=healthy`. Прямое подключение к `http://127.0.0.1:3049` без подтверждения ingress должно отвечать `403`. По существующему HTTPS-адресу проверьте оба аккаунта, роли, S01 и S10, импорт, аналитические выгрузки, доступность ИИ и SSE. Затем создайте отдельный снимок через `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool backup $candidateDb (Join-Path $safe 'verified-v3') 2`. Проверьте его командой `verify` и убедитесь, что `Get-ReleaseSchemaVersion` вернула 3.

## Откат с сохранением новых данных

В изолированной репетиции Phase 9 отказалась открыть v3, а запуск с восстановленной v2 сохранил действующий сеанс. При первом переключении откат с сохранением v3 подтвердил работоспособность обеих прежних учётных записей по HTTPS. При откате остановите входящий трафик и завершите записи. Сохраните v3 вместе с новыми решениями, аудитом и импортами.

```powershell
$post = Join-Path $safe 'rollback-v3'
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool backup $candidateDb $post 3
if ($LASTEXITCODE) { throw 'Сохраните рабочий файл v3 и устраните ошибку backup перед откатом.' }
$v3 = (Get-ChildItem -LiteralPath $post -File -Filter 'shiftlens-*.sqlite' | Select-Object -First 1).FullName
if (!$v3) { throw 'Не найден снимок v3.' }
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool verify $v3
if ($LASTEXITCODE) { throw 'Снимок v3 не прошёл проверку.' }
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool verify $previous.Database
if ($LASTEXITCODE) { throw 'Проверьте восстановление v2 в новый файл.' }
if ((Get-ReleaseSchemaVersion $previous.Database) -ne 2) { throw 'Для запуска Phase 9 понадобится восстановленная v2.' }
$next = Read-RemoteJurySettings $old $origin
```

Выполните приведённую выше команду ручного запуска Next.js с `$next` из Phase 9, затем прежнюю команду ngrok с прежним профилем и доменом. Если исходная v2 недоступна, восстановите `$v2` через `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $dbTool restore $v2 $newV2Path` в новый закрытый файл и укажите этот путь в `SHIFTLENS_DB_PATH` при ручном запуске Phase 9. Оригинальные файлы и снимки сохраняются. Записи, сделанные после переключения, доступны в отдельной v3. Перед следующим выпуском разберите их с владельцем приложения в отдельной копии.
