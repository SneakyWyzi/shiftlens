# База данных ShiftLens

SQLite хранит анализы ИИ, решения мастеров, записи аудита, пользователей, сессии и реестр загруженных смен. Исходные S01–S10 читаются из `data/`. Для новых смен первичные данные сохраняются в SQLite в виде оригинальных CSV. События эмулятора остаются в памяти процесса.

Схема взята из [migrations.ts](../src/features/downtime-decisions/migrations.ts). Все девять таблиц объявлены `STRICT`. Для всех перечисленных столбцов SQL `DEFAULT` отсутствует. Значения вроде `enabled = 1`, первой ревизии `1` и времени создания задаёт код записи. `NULL` в таблицах ниже означает, что схема разрешает такое значение. Первичные ключи `TEXT` в этих `STRICT`-таблицах обязательны.

## Связи ER

Линии показывают только внешние ключи SQLite. Группы столбцов одного составного ключа указаны под диаграммой. Метка `UK` отмечает отдельный уникальный столбец. Составные ограничения уникальности перечислены в описании таблиц.

```mermaid
erDiagram
    users ||..o{ sessions : "user_id"
    users |o..o{ security_events : "actor_id"
    users |o..o{ security_events : "target_user_id"
    ai_analyses |o..o{ decisions : "анализ той же версии STOP"
    ai_analyses |o..o{ decision_events : "анализ той же версии STOP"
    decisions ||..o{ decision_events : "ключ версии STOP"
    users ||..o{ import_packages : "author_id"
    import_packages ||..o{ import_files : "package_id"
    import_packages ||..o{ imported_shifts : "package_id"

    users {
        TEXT id PK
        TEXT username UK
        TEXT role
        INTEGER enabled
    }
    sessions {
        TEXT token_hash PK
        TEXT user_id FK
        INTEGER expires_at
    }
    security_events {
        TEXT id PK
        TEXT actor_id FK
        TEXT target_user_id FK
        TEXT event_type
    }
    ai_analyses {
        TEXT id PK
        TEXT machine_id
        TEXT shift_id
        TEXT stop_id
        TEXT fingerprint
        TEXT response
    }
    decisions {
        TEXT machine_id PK, FK
        TEXT shift_id PK, FK
        TEXT stop_id PK, FK
        TEXT fingerprint PK, FK
        TEXT analysis_id FK
        INTEGER revision
    }
    decision_events {
        TEXT id PK
        TEXT machine_id FK
        TEXT shift_id FK
        TEXT stop_id FK
        TEXT fingerprint FK
        TEXT analysis_id FK
        TEXT actor_id
        INTEGER revision
    }
    import_packages {
        TEXT id PK
        TEXT author_id FK
        TEXT content_hash
        INTEGER expires_at
        INTEGER activated_at
    }
    import_files {
        TEXT package_id PK, FK
        TEXT filename PK
        BLOB content
        TEXT sha256
    }
    imported_shifts {
        TEXT machine_id PK
        TEXT shift_id PK
        TEXT package_id FK
    }
```

- Версия остановки задаётся четвёркой `(machine_id, shift_id, stop_id, fingerprint)`. SQLite связывает с ней `decision_events → decisions`.
- Связи `decisions → ai_analyses` и `decision_events → ai_analyses` содержат пять полей `(analysis_id, machine_id, shift_id, stop_id, fingerprint)` и указывают на `(id, machine_id, shift_id, stop_id, fingerprint)`. При `analysis_id = NULL` ссылки на анализ нет.
- Для внешних ключей действуют `ON UPDATE NO ACTION` и `ON DELETE NO ACTION`. Исключение — `import_files.package_id` с `ON DELETE CASCADE`, очищающий файлы просроченных предпросмотров.
- Связь идентификаторов смены и STOP с CSV проверяет приложение. `decision_events.actor_id` логически указывает на автора. Внешнего ключа на `users` у этого поля нет. Имя и роль автора сохраняются на момент решения, ранние записи демонстрационного актёра остаются читаемыми.

## Таблицы

### `ai_analyses`

Одна строка на один сохранённый ответ модели. Повторный анализ той же остановки создаёт новую строку.

| Столбец | Тип | NULL | Значение и ограничения |
| --- | --- | --- | --- |
| `id` | `TEXT` | нет | PK, UUID анализа |
| `machine_id` | `TEXT` | нет | Станок |
| `shift_id` | `TEXT` | нет | Смена |
| `stop_id` | `TEXT` | нет | `record_id` остановки из `states.csv` |
| `fingerprint` | `TEXT` | нет | SHA-256 версии свидетельств |
| `model` | `TEXT` | нет | Идентификатор модели |
| `response` | `TEXT` | нет | Полный ответ, `CHECK(json_valid(response))` |
| `created_at` | `TEXT` | нет | Время создания UTC в ISO 8601 |

**Ключи и индексы.** PK `id`. `UNIQUE(id, machine_id, shift_id, stop_id, fingerprint)` создаёт ключ для составных ссылок. `analyses_stop(machine_id, shift_id, stop_id, created_at)` — неуникальный индекс. Внешних ключей нет. JSON Schema и ссылки на источники проверяет приложение. [Код сохранения](../src/features/downtime-decisions/repository.ts)

### `decisions`

Текущее подтверждённое человеком решение для версии STOP. Запись обновляется при каждой значимой правке.

| Столбец | Тип | NULL | Значение и ограничения |
| --- | --- | --- | --- |
| `machine_id` | `TEXT` | нет | Станок, часть PK и составного FK на анализ |
| `shift_id` | `TEXT` | нет | Смена, часть PK и составного FK на анализ |
| `stop_id` | `TEXT` | нет | Остановка, часть PK и составного FK на анализ |
| `fingerprint` | `TEXT` | нет | Версия, часть PK и составного FK на анализ |
| `category` | `TEXT` | нет | `CHECK` допускает `breakdown`, `changeover`, `material_wait`, `other` |
| `analysis_id` | `TEXT` | да | ID анализа, часть составного FK на `ai_analyses` |
| `explanation` | `TEXT` | нет | Обоснование. В допустимых случаях приложение сохраняет пустую строку |
| `clarification_question` | `TEXT` | да | Вопрос из связанного анализа |
| `clarification_answer` | `TEXT` | нет | Ответ мастера или пустая строка |
| `revision` | `INTEGER` | нет | Номер редакции, `CHECK(revision > 0)` |
| `created_at` | `TEXT` | нет | Время первого решения UTC в ISO 8601 |
| `updated_at` | `TEXT` | нет | Время последней записи UTC в ISO 8601 |

**Ключи и индексы.** PK `(machine_id, shift_id, stop_id, fingerprint)` создаёт уникальный индекс. Других индексов и `UNIQUE` нет. Составной FK на `ai_analyses` описан выше.

### `decision_events`

История подтверждений и правок. Событие хранит снимок принятого решения и автора на тот момент.

| Столбец | Тип | NULL | Значение и ограничения |
| --- | --- | --- | --- |
| `id` | `TEXT` | нет | PK, UUID события |
| `machine_id` | `TEXT` | нет | Станок, часть обоих составных FK |
| `shift_id` | `TEXT` | нет | Смена, часть обоих составных FK |
| `stop_id` | `TEXT` | нет | Остановка, часть обоих составных FK |
| `fingerprint` | `TEXT` | нет | Версия, часть обоих составных FK |
| `event_type` | `TEXT` | нет | `CHECK` допускает `confirmed`, `revised` |
| `previous_category` | `TEXT` | да | Предыдущая категория. `CHECK` допускает те же четыре категории, что в `decisions.category`, или `NULL` |
| `category` | `TEXT` | нет | Новая категория с тем же `CHECK`, что в `decisions.category` |
| `analysis_id` | `TEXT` | да | ID анализа, часть составного FK на `ai_analyses` |
| `explanation` | `TEXT` | нет | Обоснование на момент изменения |
| `clarification_question` | `TEXT` | да | Вопрос на момент изменения |
| `clarification_answer` | `TEXT` | нет | Ответ на момент изменения или пустая строка |
| `actor_id` | `TEXT` | нет | ID автора, логическая связь |
| `actor_label` | `TEXT` | нет | Имя автора на момент действия |
| `revision` | `INTEGER` | нет | Редакция, `CHECK(revision > 0)` |
| `created_at` | `TEXT` | нет | Время действия UTC в ISO 8601 |
| `actor_role` | `TEXT` | да | Роль автора, `CHECK` допускает `master`, `manager`, `admin` или `NULL` |

**Ключи и индексы.** PK `id`. `UNIQUE(machine_id, shift_id, stop_id, fingerprint, revision)` исключает два события одной редакции. `events_stop(machine_id, shift_id, stop_id, created_at)` — неуникальный индекс. Составные FK ведут к `decisions` и `ai_analyses`. Триггеры `decision_events_no_update` и `decision_events_no_delete` останавливают `UPDATE` и `DELETE` через `RAISE(ABORT, ...)`.

### `users`

Локальные учётные записи. `password_hash` содержит версию алгоритма, случайную соль и производный ключ scrypt, закодированные в hex.

| Столбец | Тип | NULL | Значение и ограничения |
| --- | --- | --- | --- |
| `id` | `TEXT` | нет | PK, UUID пользователя |
| `username` | `TEXT` | нет | `UNIQUE`, нормализованное имя для входа |
| `display_name` | `TEXT` | нет | Отображаемое имя |
| `password_hash` | `TEXT` | нет | Формат `scrypt-v1:<соль>:<ключ>` |
| `role` | `TEXT` | нет | `CHECK` допускает `master`, `manager`, `admin` |
| `enabled` | `INTEGER` | нет | `CHECK(enabled IN (0, 1))` |
| `created_at` | `TEXT` | нет | Время создания UTC в ISO 8601 |

**Ключи и индексы.** PK `id`, уникальный индекс на `username`. Других индексов и внешних ключей нет. [Пароли](../src/features/auth/passwords.ts) · [Репозиторий пользователей](../src/features/auth/repository.ts)

### `sessions`

Сеансы пользователя. Браузер получает случайный токен, SQLite хранит SHA-256 токена. Для срока используется Unix-время в миллисекундах.

| Столбец | Тип | NULL | Значение и ограничения |
| --- | --- | --- | --- |
| `token_hash` | `TEXT` | нет | PK, SHA-256 токена в hex |
| `user_id` | `TEXT` | нет | FK → `users.id` |
| `created_at` | `INTEGER` | нет | Время создания |
| `expires_at` | `INTEGER` | нет | Время истечения, `CHECK(expires_at > created_at)` |

**Ключи и индексы.** PK `token_hash`. Неуникальные индексы `sessions_user(user_id)` и `sessions_expiry(expires_at)`. Дополнительных `UNIQUE` нет.

### `security_events`

Записи о входе, выходе и управлении аккаунтами. Событие иногда имеет только целевой аккаунт или вообще не связано с известным пользователем.

| Столбец | Тип | NULL | Значение и ограничения |
| --- | --- | --- | --- |
| `id` | `TEXT` | нет | PK, UUID события |
| `event_type` | `TEXT` | нет | `CHECK` допускает `login`, `login_rejected`, `logout`, `user_bootstrapped`, `user_created`, `user_disabled`, `password_reset`, `role_changed` |
| `actor_id` | `TEXT` | да | FK → `users.id`, инициатор |
| `target_user_id` | `TEXT` | да | FK → `users.id`, затронутый пользователь |
| `created_at` | `TEXT` | нет | Время действия UTC в ISO 8601 |

**Ключи и индексы.** PK `id`. Других индексов, `UNIQUE` и триггеров защиты от правки нет. Обработчики и CLI добавляют события через `record()`.

### `import_packages`

Предпросмотр и запись активации. Поля `id`, `author_id`, `author_label`, `source_label`, `content_hash`, `validation_outcome` — обязательные `TEXT`. `author_id` ссылается на `users.id`, имя автора сохраняется снимком. `content_hash` — 64 символа. `validation_outcome` принимает `valid` или `warnings`. Поля `schema_version`, `byte_count`, `row_count`, `created_at` и `expires_at` — обязательные `INTEGER`. Версия формата равна 1, объём и число строк положительные, срок позже времени создания. `activated_at INTEGER` допускает `NULL` и при активации содержит время не ранее создания. Даты хранятся в миллисекундах Unix.

PK `id`. Уникальный частичный индекс `imports_active_hash` действует для активного пакета. Частичные индексы `imports_pending_expiry` и `imports_pending_owner` обслуживают незавершённые предпросмотры. Триггеры запрещают правку и удаление активного пакета.

### `import_files`

Обязательные `package_id`, `filename` и `sha256` имеют тип `TEXT`, `content` — `BLOB`, `byte_count` и `row_count` — `INTEGER`. Имя выбирается из семи допустимых CSV, хеш имеет 64 символа. Размер положительный и равен длине BLOB. Число строк неотрицательное.

PK `(package_id, filename)`, FK `package_id → import_packages.id`. Триггеры запрещают обновление всех оригиналов и вставку или удаление файлов уже активного пакета. BLOB содержит исходные байты, включая BOM и разрывы строк.

### `imported_shifts`

Обязательные `TEXT`-поля `machine_id`, `shift_id`, `package_id`, `start_at`, `end_at` и `product`. Даты сохраняют исходные метки. PK `(machine_id, shift_id)`, FK `package_id → import_packages.id`, индекс `imported_shifts_package(package_id)`. Триггеры запрещают обновление, удаление и позднее добавление смены в активный пакет. Сопоставление с защищёнными ключами файлов S01–S10 выполняет приложение. [Жизненный цикл импорта](data-ingestion.md)

## Транзакции, версии и сохранность

- `openDatabase()` включает `busy_timeout = 5000`, `foreign_keys = ON` и `journal_mode = WAL` для файловой БД. `databasePath()` запрещает размещение в `public/`. Управляйте доступом к файлу средствами ОС. `DatabaseSync` выполняет SQL синхронно. [Конфигурация](../src/lib/database.ts)
- `migrate()` читает `PRAGMA user_version` и применяет миграции в транзакции `BEGIN IMMEDIATE`. Версия 1 добавляет анализы, решения и аудит. Версия 2 добавляет пользователей, сессии, события безопасности и допускающее `NULL` поле `decision_events.actor_role`. Версия 3 добавляет три таблицы реестра и их ограничения. Старые строки сохраняются.
- `canonicalStop()` строит отпечаток SHA-256 от ключа остановки, состояния, границ, длительности и отсортированных оригинальных свидетельств. Изменение источника создаёт новый ключ версии. Прежние решения остаются в истории и исключаются из текущих агрегатов. [Отпечаток](../src/features/downtime-decisions/canonical.ts)
- `saveDecision()` под блокировкой записи сравнивает `expectedRevision` с текущим номером, проверяет связь с последним анализом данной версии, записывает решение и событие аудита. Ошибка откатывает обе операции. Повтор точно той же правки при подходящей ревизии возвращает уже сохранённое состояние. [Решения и аудит](../src/features/downtime-decisions/repository.ts)
- Сессии выделены из пользователей, анализы отделены от решений, аудит вынесен в таблицу событий. Осознанно дублируются имя и роль автора, вопрос, ответ и обоснование на момент правки. Ответ модели хранится JSON целиком, чтобы сохранить его структуру и ссылки на источник.
- Решения, история, аккаунты и действующие сеансы сохраняются после перезапуска при том же файле БД. Для резервной копии используйте согласованный снимок SQLite с учётом WAL. Эмуляция и лимиты запросов живут в памяти процесса.

## Короткие примеры SQL

Фрагменты показывают структуру запросов. Значения подставляются через связанные параметры. Ниже нет данных пользователей или секретов.

```sql
SELECT * FROM decisions
WHERE machine_id = ? AND shift_id = ? AND stop_id = ? AND fingerprint = ?;
```

```sql
SELECT users.id, display_name, role
FROM sessions JOIN users ON users.id = sessions.user_id
WHERE token_hash = ? AND expires_at > ? AND enabled = 1;
```

[Архитектура](architecture.md) · [Безопасность](security.md) · [Метрики](calculations.md)
