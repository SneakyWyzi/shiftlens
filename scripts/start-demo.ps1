[CmdletBinding()]
param(
    [switch]$Install,
    [switch]$NoAI,
    [switch]$EvaluationDatabase,
    [switch]$InitializeAccounts,
    [ValidateRange(1024, 65535)][int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$keys = @('SHIFTLENS_HTTP_DEMO', 'SHIFTLENS_DB_PATH', 'SHIFTLENS_AI_DISABLED')
$previous = @{}
foreach ($key in $keys) { $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }

function Run-Npm([string[]]$Arguments, [string]$Failure) {
    & npm.cmd @Arguments
    if ($LASTEXITCODE -ne 0) { throw $Failure }
}

Push-Location -LiteralPath $root
try {
    if (!(Get-Command node.exe -ErrorAction SilentlyContinue) -or (node --version) -notmatch '^v24\.') {
        throw 'Установите Node.js 24 LTS с npm и снова откройте PowerShell. https://nodejs.org/download'
    }
    if (!(Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw 'npm.cmd не найден. Установите Node.js 24 LTS с npm и проверьте PATH.'
    }
    Write-Host "Среда: $(node --version) · npm $(npm.cmd --version)"

    if (!(Test-Path -LiteralPath '.env.local')) {
        [IO.File]::Copy((Join-Path $root '.env.example'), (Join-Path $root '.env.local'), $false)
        Write-Host 'Создан .env.local из .env.example.'
    }

    if ($Install -or !(Test-Path -LiteralPath 'node_modules/next/dist/bin/next') -or !(Test-Path -LiteralPath 'node_modules/typescript/bin/tsc')) {
        Run-Npm @('ci', '--include=dev') 'Установка зависимостей завершилась ошибкой. Проверьте интернет, доступ к npm и свободное место.'
    }

    if ($EvaluationDatabase) { $env:SHIFTLENS_DB_PATH = '.runtime/jury.sqlite' }
    if ($NoAI) { $env:SHIFTLENS_AI_DISABLED = '1' }

    # Resolve the same production dotenv layers as Next.js. Never print the environment files.
    $probe = @'
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { databasePath } from './src/lib/database.ts';

const require = createRequire(import.meta.url);
const nextRequire = createRequire(require.resolve('next/package.json'));
const { loadEnvConfig } = nextRequire('@next/env');
process.env.NODE_ENV = 'production';
loadEnvConfig(process.cwd(), false, { info() {}, error() { throw new Error('Invalid dotenv'); } });
const path = databasePath();
let hasUsers = false;
if (process.argv.includes('--check-accounts') && existsSync(path)) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'users'").get();
    hasUsers = Boolean(hasTable && db.prepare('SELECT 1 FROM users LIMIT 1').get());
  } finally { db.close(); }
}
const model = process.env.OLLAMA_MODEL?.trim() || 'qwen3.5:9b';
const aiDisabled = process.env.SHIFTLENS_AI_DISABLED === '1';
let aiStatus = aiDisabled ? 'disabled' : 'unreachable';
if (!aiDisabled) {
  try {
    const url = new URL(process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434');
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        || url.username || url.password || url.search || url.hash) {
      aiStatus = 'invalid_url';
    } else {
      url.pathname = `${url.pathname.replace(/\/$/, '')}/api/tags`;
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(3000) });
      if (response.ok) {
        const tag = model.split('/').at(-1)?.includes(':') ? model : `${model}:latest`;
        aiStatus = (await response.json()).models?.some(({ name }) => name === tag) ? 'ready' : 'missing_model';
      }
    }
  } catch { /* local Ollama is unavailable */ }
}
console.log(JSON.stringify({ path, hasUsers, model, aiStatus, httpsConfigured: Boolean(process.env.SHIFTLENS_HTTPS_ORIGIN) }));
'@
    $probeArgs = @('--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--input-type=module', '-')
    if ($InitializeAccounts) { $probeArgs += '--check-accounts' }
    $settings = $probe | & node @probeArgs | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$settings) {
        throw 'Не удалось прочитать настройки запуска или открыть базу в режиме проверки. Проверьте .env.local и SHIFTLENS_DB_PATH.'
    }
    if ($settings.httpsConfigured) {
        throw 'Настроен SHIFTLENS_HTTPS_ORIGIN. Для локального показа используйте отдельную копию с локальной конфигурацией. Настройки HTTPS сохранены.'
    }

    $env:SHIFTLENS_HTTP_DEMO = '1'
    # The CLI and Next.js must use the same file even if production dotenv layers differ.
    $env:SHIFTLENS_DB_PATH = $settings.path
    if ($settings.aiStatus -eq 'ready') {
        Write-Host "Ollama доступен, модель: $($settings.model)."
    } elseif ($settings.aiStatus -eq 'disabled') {
        Write-Host 'Запуск без ИИ. Ручное расследование доступно.'
    } else {
        if (!(Get-Command ollama.exe -ErrorAction SilentlyContinue)) {
            Write-Host 'Ollama отсутствует в PATH. Установка для Windows: https://ollama.com/download/windows'
        }
        switch ($settings.aiStatus) {
            'missing_model' { Write-Host "Настроенная модель отсутствует. Проверьте ollama list. Для загрузки: ollama pull $($settings.model)" }
            'invalid_url' { Write-Host 'Проверьте OLLAMA_BASE_URL. Нужен локальный HTTP(S)-адрес без логина, пароля и параметров.' }
            default { Write-Host 'Ollama недоступен. Запустите Ollama или ollama serve, затем проверьте ollama list.' }
        }
        if ((Read-Host 'Продолжить без ИИ? [y/д]') -notmatch '^(y|yes|д|да)$') {
            throw 'Запуск отменён. Настройте Ollama или повторите команду с -NoAI.'
        }
        $env:SHIFTLENS_AI_DISABLED = '1'
    }

    if ($EvaluationDatabase) { Write-Host 'База проверки: .runtime/jury.sqlite.' }
    if ($InitializeAccounts -and !$settings.hasUsers) {
        Write-Host 'Заполните пароли новых аккаунтов (от 12 символов). Для двух команд create подтвердите администратора jury-admin.'
        Run-Npm @('run', 'users', '--', 'bootstrap', 'jury-admin', 'Администратор проверки') 'Не удалось инициализировать администратора. Проверьте ввод и права на файл базы.'
        Run-Npm @('run', 'users', '--', 'create', 'jury-master', 'master', 'Мастер проверки') 'Не удалось создать мастера. Повторите только команду create из README.'
        Run-Npm @('run', 'users', '--', 'create', 'jury-manager', 'manager', 'Руководитель проверки') 'Не удалось создать руководителя. Повторите только команду create из README.'
    } elseif ($InitializeAccounts) {
        Write-Host 'В этой базе уже есть аккаунты. Существующие записи сохранены.'
    } else {
        Write-Host 'При первом запуске добавьте -InitializeAccounts или создайте аккаунты через npm.cmd run users по README.'
    }

    Run-Npm @('run', 'build') 'Сборка завершилась ошибкой. Проверьте сообщения выше и при необходимости повторите запуск с -Install.'
    Write-Host "Откройте http://127.0.0.1:$Port после сообщения Ready. Для остановки нажмите Ctrl+C."
    Run-Npm @('run', 'start', '--', '--port', "$Port") 'Сервер не запустился. Если порт занят, укажите свободный -Port, например 3100.'
} finally {
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process') }
    Pop-Location
}
