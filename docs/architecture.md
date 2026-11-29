# Архитектура ShiftLens

Next.js обслуживает страницы и API в одном приложении. Сервер читает исторические CSV, открывает SQLite и обращается к локальной модели. React показывает расчёты, ведёт состояние фильтров и подписывается на мониторинг. Эмулятор хранит отдельную проекцию смены в памяти процесса.

```mermaid
flowchart LR
    Browser["Браузер · React"]
    Tunnel["ngrok · транспорт удалённого показа"]
    subgraph Server["Next.js · Node.js 24"]
        Gateway["proxy.ts и проверка сессии"]
        Pages["Серверные страницы"]
        API["API-обработчики"]
        Loader["Чтение CSV и Zod"]
        Domain["Хронология и формулы OEE"]
        Analytics["Аналитика"]
        Repo["Репозитории решений и сессий"]
        Provider["Провайдер и проверка ответа ИИ"]
        Replay["Эмулятор и приёмник событий"]
    end
    Files["Исходные CSV"]
    DB[("SQLite")]
    Ollama["Ollama · Qwen3.5:9b"]
    Browser <-->|HTTPS · страницы, API и SSE| Tunnel
    Tunnel <-->|loopback HTTP| Gateway
    Browser <-->|локальный показ| Gateway
    Gateway --> Pages
    Gateway <--> API
    Pages --> Loader
    Pages --> Repo
    Pages --> Analytics
    API --> Loader
    API --> Repo
    API --> Provider
    API --> Replay
    Loader --> Files
    Loader --> Domain
    Analytics --> Domain
    Analytics --> Repo
    Replay --> Loader
    Replay --> Domain
    Replay -->|снимки для SSE| API
    Repo --> DB
    Provider -->|локальный HTTP| Ollama
```

Туннель передаёт запросы к production-серверу на хосте показа. База SQLite, исходные CSV, доменные расчёты и Ollama работают на этом хосте. Локальная установка обращается к приложению напрямую. [Режим удалённого показа](remote-jury.md)

## Границы модулей

| Каталог или файл | Ответственность |
| --- | --- |
| [`src/app/`](../src/app/) | Страницы `/`, `/login`, `/stops`, `/monitoring`, `/analytics`. `route.ts` в `api/` связывает права с HTTP-обработчиками. |
| [`src/proxy.ts`](../src/proxy.ts) | Входная проверка адреса и транспорта, перенаправление на вход при отсутствии cookie, заголовки кеширования. Действительность сессии проверяют страница или API. |
| [`src/domain/`](../src/domain/) | Структуры смен, валидация CSV, хронология, сопоставление свидетельств и формулы OEE. Чистые функции работают без UI и БД. |
| [`shift-workspace/`](../src/features/shift-workspace/) | Серверная загрузка пакетов и сводок. Обзор, журнал, панель расследования и форматирование времени. |
| [`auth/`](../src/features/auth/) | Пароли и токены, проверки `requireUser()` и `protect()`, матрица ролей, обработчики входа и выхода. |
| [`downtime-ai/`](../src/features/downtime-ai/) | Структура входа и ответа, сбор свидетельств, вызов Ollama, проверка ссылок и лимиты запросов. |
| [`downtime-decisions/`](../src/features/downtime-decisions/) | Миграции, разрешение идентификаторов STOP, отпечатки, запись решений и истории, агрегация простоев. |
| [`monitoring/`](../src/features/monitoring/) | Источник S01, события, виртуальные часы, приёмник, SSE, перемотка и экран мониторинга. |
| [`analytics/`](../src/features/analytics/) | Проверка фильтров, выбор смен, расчёт производственных потерь, сравнение и визуализация. |
| [`src/lib/database.ts`](../src/lib/database.ts) | Путь и открытие SQLite, настройка WAL, внешние ключи и запуск миграций. |
| [`data/`](../data/) и [`scripts/`](../scripts/) | Исходные пакеты, памятка участника, CLI управления аккаунтами и отдельная проверка модели. |

`ParticipantWorkspace()` — серверный компонент. Он передаёт сериализуемые результаты в клиентский `ShiftWorkspace`. В браузере меняются выбор смены, фильтры и состояние панели `StopPanel`. Серверная страница `AnalyticsContent()` проверяет роль и строит аналитику по параметрам URL. [Исторические страницы](../src/features/shift-workspace/workspace-page.tsx) · [Аналитика](../src/app/analytics/page.tsx)

## 1. Вход

1. `LoginForm` отправляет имя и пароль в `POST /api/auth/login`.
2. `createAuthHandlers().login()` проверяет режим доступа, `Origin`, формат и размер JSON, затем лимит попыток.
3. `openAuthRepository().login()` проверяет scrypt и статус аккаунта. SQLite получает хеш нового токена и событие входа. Предыдущий токен этого браузера отзывается, если есть.
4. Ответ устанавливает cookie. `requireUser()` на страницах и `protect()` на API извлекают токен и заново читают сессию и роль из SQLite.

[Форма входа](../src/features/auth/login-form.tsx) · [HTTP-обработчики](../src/features/auth/http.ts) · [Сессии](../src/features/auth/repository.ts)

## 2. Историческая смена

1. `/` и `/stops` вызывают `WorkspacePage()`. Серверный `ParticipantWorkspace()` вызывает `requireUser()`.
2. `loadParticipantShifts()` читает оба пакета через `loadParticipantBundle()`. `importShifts()` проверяет и группирует записи по `(machine_id, shift_id)`.
3. `investigateShift()` строит хронологию, сопоставляет свидетельства и рассчитывает метрики. `buildSummaries()` добавляет актуальный статус анализа и подтверждённую категорию из SQLite.
4. `ShiftWorkspace()` показывает выбранную смену или журнал. `StopPanel()` обращается к `GET /api/stop-investigation`, когда нужны полные анализы и история конкретной остановки.

[Загрузка](../src/features/shift-workspace/load-participant-shifts.ts) · [Расчёт смены](../src/domain/investigation.ts) · [Сводки](../src/features/downtime-decisions/projections.ts)

## 3. ИИ-анализ остановки

```mermaid
sequenceDiagram
    participant UI as Панель расследования
    participant API as Next.js API
    participant CSV as Исторические данные
    participant Qwen as Локальный Ollama
    participant DB as SQLite
    UI->>API: POST /api/stop-analysis с ключом STOP
    API->>API: Сессия, право analyze, Origin, лимит, Zod
    API->>CSV: loadParticipantShifts и resolveStop
    CSV-->>API: Интервал и исходные свидетельства
    API->>Qwen: Инструкция, свидетельства, JSON Schema
    Qwen-->>API: Структурированный ответ
    API->>API: validateAnalysis, проверка статуса и ссылок
    API->>DB: storeAnalysis
    API-->>UI: Рекомендация, вопрос и снимок STOP
    UI->>API: POST /api/stop-investigation с решением мастера
    API->>API: Право decide, отпечаток и expectedRevision
    API->>DB: Решение и событие аудита одной транзакцией
    API-->>UI: Новый снимок и сводка
```

`createStopAnalysisHandlers()` принимает идентификаторы. `resolveStop()` выбирает исходный интервал, `analyzeStop()` формирует пакет по проверенным источникам, `createOllamaProvider().complete()` отправляет его модели. `validateAnalysis()` проверяет JSON, статус, категорию, наличие уточнения и ссылки на реальные записи. При некорректном результате выполняется до одной повторной попытки. `storeAnalysis()` сохраняет только проверенный ответ. Ошибка Ollama оставляет ручной разбор доступным. [Маршрут](../src/app/api/stop-analysis/route.ts) · [Анализ](../src/features/downtime-ai/investigate-stop.ts) · [Ollama](../src/features/downtime-ai/ollama.ts)

## 4. Подтверждение или правка

`StopPanel.save()` передаёт категорию, отпечаток, ожидаемую ревизию и поля решения. `protect()` требует роль с правом `decide`. `createInvestigationHandlers().POST()` снова находит STOP и вызывает `saveDecision()`. Репозиторий проверяет актуальность источника и ревизии, последнюю рекомендацию для этой версии и обоснование там, где оно обязательно. Данные мастера берутся из сессии. В одну транзакцию входят запись `decisions` и добавление `decision_events`. [Панель](../src/features/shift-workspace/stop-panel.tsx) · [Запись](../src/features/downtime-decisions/repository.ts)

## 5. Пересчёт длительностей по категориям

`buildSummaries()` выбирает решения по актуальному отпечатку. `aggregateDowntime()` складывает зарегистрированные интервалы STOP. Длительность присваивается подтверждённой категории или группе «Без категории». Обзор обновляет сводку и запрашивает серверное обновление. `/api/investigation-summary` использует ту же агрегацию, а `/analytics` вызывает её для каждой смены выборки. Смена причины переносит минуты между категориями. Формулы OEE продолжают использовать интервалы CSV. [Агрегация](../src/features/downtime-decisions/aggregation.ts) · [Обзор](../src/features/shift-workspace/shift-workspace.tsx) · [Парето](../src/features/analytics/calculations.ts)

## 6. Воспроизведение S01

1. `POST /api/monitoring` проверяет `controlReplay`. `createReplayEngine()` допускает один запуск на процесс. Активным запуском управляет запустивший его мастер. Остальные роли с правом чтения могут наблюдать.
2. `prepareS01()` берёт TPA-01/S01 из базового пакета. `normalizeReplay()` создаёт 741 событие. При одинаковом времени сначала идёт начало смены, затем цикл, конец состояния, начало следующего состояния, сообщение, заметка, ОТК и завершение смены. Дополнительный порядок задают номер цикла или ID источника.
3. `tick()` раз в 50 мс двигает виртуальные часы от монотонного таймера. Скорости `×60`, `×120`, `×300` и `×600`. `receive()` проверяет схему и порядок, игнорирует точный дубликат. До события закрытия интервал имеет `end = null`. Заметки публикуются в конце наблюдения, сводка ОТК — в конце смены.
4. `GET /api/monitoring` отдаёт по SSE снимок и новые события. Поток регулярно проверяет сессию. `Last-Event-ID` содержит запуск, ревизию и последовательность. `mergeReplayFrame()` отбрасывает старые ревизии и повторные события.
5. `seek()` приостанавливает движение часов, выпускает все события до выбранной позиции или собирает проекцию заново при перемотке назад. Новая ревизия заставляет клиентов заменить состояние. `reconcileReplay()` сверяет финал с историческим расчётом.
6. SVG станка получает принятое состояние. CSS анимирует работу, учитывает настройку уменьшения движения и замирает на паузе. При ошибке рендера `MachineBoundary` показывает статический вариант.

[Порядок событий](../src/features/monitoring/normalize.ts) · [Движок](../src/features/monitoring/engine.ts) · [Приёмник](../src/features/monitoring/projection.ts) · [SSE](../src/features/monitoring/http.ts) · [Сверка](../src/features/monitoring/reconcile.ts)

## 7. Импорт наборов

Реализован **файловый импорт фиксированных пакетов**. `loadParticipantBundle()` читает семь CSV из базового или расширенного каталога. `importShifts()` проверяет поля, связи, интервалы и сводку качества, затем возвращает наборы смен в памяти. Ошибка сообщает файл, строку и поле, когда они известны. Дальше исторический путь вызывает `investigateShift()`. `prepareS01()` переиспользует загрузчик и преобразует пакет в поток воспроизведения. Сохранение импортированных наборов в SQLite, экран загрузки, предпросмотр и принятие новой версии набора отсутствуют. [Форматы](../data/README.txt) · [Импорт](../src/domain/import-shifts.ts) · [Загрузчик](../src/features/shift-workspace/load-participant-shifts.ts)

## Компромиссы и масштабирование

- Один процесс упрощает локальный запуск. Общий эмулятор и лимиты в памяти сбрасываются при рестарте. Для нескольких процессов понадобятся единый источник состояния и согласованные лимиты.
- Исторические запросы читают оба пакета заново. `buildSummaries()` запрашивает сводки для остановок отдельно, а обзор и журнал получают набор смен целиком. При росте данных потребуется оценить индексирование, пакетную загрузку статусов и серверную пагинацию.
- SQLite сохраняет решения и сессии на локальном диске. Синхронная запись и один писатель ограничивают рост числа параллельных правок. Ollama анализирует один запрос одновременно в процессе приложения.
- Часть правил допустимости плана сейчас отличается между обзором и аналитикой при сочетании полного ОТК и разрыва сигнала. Для новых источников этот случай требует общего бизнес-правила. [Точное поведение метрик](calculations.md)

[README](../README.md) · [База данных](database.md) · [Безопасность](security.md)
