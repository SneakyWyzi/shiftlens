"use client";

import { Check, CircleAlert, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";
import { SHIFT_CSV_FILES } from "@/domain/csv-contract";
import { countLabel, percentLabel, sourceDate, sourceInterval } from "../shift-workspace/presentation";
import { withContext } from "../shift-workspace/workspace-shell";
import { IMPORT_LIMITS } from "./contracts";
import type { ImportHistory, ImportIssue, ImportPreview } from "./contracts";

const schedule = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Qyzylorda" });
const sizeLabel = (bytes: number) => `${countLabel(Math.round(bytes / 1024 * 10) / 10)} КиБ`;
const conflictLabels = { participant: "Исходная смена защищена", imported: "Смена уже в реестре" };

function Preview({ preview }: { preview: ImportPreview }) {
  return <section className="surface import-panel" aria-labelledby="import-preview">
    <h2 id="import-preview" className="panel-title">Предпросмотр пакета</h2>
    <dl className="import-summary">
      <div><dt>Смены</dt><dd>{preview.shifts.length}</dd></div><div><dt>Станки</dt><dd>{preview.machines}</dd></div>
      <div><dt>Файлы</dt><dd>{preview.files.length}</dd></div><div><dt>Записи</dt><dd>{countLabel(preview.rows)}</dd></div>
    </dl>
    <p>Источник <strong>{preview.source}</strong></p>
    <div className="import-table-scroll" role="region" aria-label="Показатели смен для активации" tabIndex={0}>
      <table className="import-table"><thead><tr>
        {["Станок / смена", "Дата и изделие", "Покрытие", "OEE", "Доступность", "Производительность", "Качество", "Реестр"].map((title) => <th scope="col" key={title}>{title}</th>)}
      </tr></thead><tbody>{preview.shifts.map((shift) => <tr key={JSON.stringify([shift.machine_id, shift.shift_id])}>
        <th scope="row" className="technical">{shift.machine_id} / {shift.shift_id}</th>
        <td>{sourceDate(shift.start)} <small>{shift.product}</small></td><td>{percentLabel(shift.coverage)}</td><td>{percentLabel(shift.oee)}</td>
        <td>{percentLabel(shift.availability)}</td><td>{percentLabel(shift.performance)}</td><td>{percentLabel(shift.quality)}</td>
        <td>{preview.existingId ? "Уже добавлена" : shift.conflict ? <span className="text-loss">{conflictLabels[shift.conflict]}</span> : "Новая смена"}</td>
      </tr>)}</tbody></table>
    </div>
    {preview.shifts.some((shift) => shift.warnings.length > 0) && <div className="import-notice">
      <h3>Предупреждения о качестве данных</h3>
      <ul>{preview.shifts.flatMap((shift) => shift.warnings.map((warning) => <li key={JSON.stringify([shift.machine_id, shift.shift_id, warning])}>
        <strong>{shift.machine_id} / {shift.shift_id}</strong> · {warning}</li>))}</ul>
    </div>}
    <details><summary>Состав пакета и контрольная сумма</summary><ul className="import-files-meta">
      {preview.files.map((file) => <li key={file.filename}><code>{file.filename}</code><span>{countLabel(file.rows)} зап. · {sizeLabel(file.bytes)}</span></li>)}
    </ul><p className="technical import-hash">SHA-256 {preview.contentHash}</p></details>
    {preview.existingId ? <p role="status">Этот пакет уже действует. Повторного добавления не будет.</p>
      : !preview.previewId ? <p className="text-loss" role="alert">Из-за конфликта идентификаторов ни одна смена этого пакета не может быть добавлена.</p>
        : <p className="import-muted">Будет добавлено смен: {preview.shifts.length}. Предпросмотр действителен до {schedule.format(preview.expiresAt!)} (UTC+05).</p>}
  </section>;
}

export function UploadForm() {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [issue, setIssue] = useState<ImportIssue | null>(null);
  const [busy, setBusy] = useState<"upload" | "confirm" | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const localIssue = files.length > 0 && (files.length > SHIFT_CSV_FILES.length || files.some((file) => !SHIFT_CSV_FILES.some((name) => name === file.name)))
    ? "Выберите только семь файлов из списка."
    : files.some((file) => file.size > IMPORT_LIMITS.fileBytes) || files.reduce((sum, file) => sum + file.size, 0) > IMPORT_LIMITS.packageBytes
      ? "Превышен размер файла или пакета." : null;
  const ready = !localIssue && SHIFT_CSV_FILES.every((name) => files.filter((file) => file.name === name).length === 1);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy("upload"); setIssue(null); setNotice(null); setPreview(null); setConfirmed(false);
    try {
      const response = await fetch("/api/imports", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) setIssue(result.issue ?? { detail: "Не удалось проверить пакет. Проверьте доступ и повторите загрузку." });
      else setPreview(result.preview);
    } catch { setIssue({ detail: "Не удалось связаться с сервером. Повторите загрузку." }); }
    finally { setBusy(null); }
  }

  async function activate() {
    if (!preview?.previewId || !confirmed || busy) return;
    setBusy("confirm"); setIssue(null);
    try {
      const response = await fetch("/api/imports", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ previewId: preview.previewId, contentHash: preview.contentHash }) });
      const result = await response.json();
      if (!response.ok) setIssue(result.issue ?? { detail: "Не удалось активировать пакет. Проверьте доступ и повторите запрос." });
      else {
        setPreview(null); setConfirmed(false);
        setNotice(result.alreadyActive ? "Пакет уже активирован." : "Смены добавлены в реестр. Они доступны в обзоре, журнале и аналитике.");
        router.refresh();
      }
    } catch { setIssue({ detail: "Ответ сервера не получен. Подтверждение можно отправить повторно." }); }
    finally { setBusy(null); }
  }

  return <>
    <form className="surface import-panel import-form" onSubmit={upload} aria-labelledby="import-upload" aria-busy={busy === "upload"}>
      <h2 id="import-upload" className="panel-title">1. Выбор файлов и проверка</h2>
      <p className="import-muted">Выберите семь CSV одновременно. До 1 МиБ на файл и 2 МиБ на пакет.</p>
      <div className="import-fields">
        <label>Файлы пакета <input type="file" name="files" accept=".csv,text/csv" multiple disabled={Boolean(busy)} onChange={(event) => {
          setFiles(Array.from(event.currentTarget.files ?? [])); setPreview(null); setIssue(null); setNotice(null); setConfirmed(false);
        }} /></label>
        <label>Источник данных <input name="source" maxLength={120} required defaultValue="Ручная загрузка CSV" disabled={Boolean(busy)} onChange={() => {
          setPreview(null); setIssue(null); setConfirmed(false);
        }} /></label>
      </div>
      <ul className="import-checklist" aria-label="Состав пакета">{SHIFT_CSV_FILES.map((name) => {
        const count = files.filter((file) => file.name === name).length;
        return <li key={name}><code>{name}</code><span className={count > 1 ? "text-loss" : undefined}>
          {count === 1 ? <><Check size={13} aria-hidden="true" /> Выбран</> : count > 1 ? "Дубликат" : "Не выбран"}</span></li>;
      })}</ul>
      {localIssue && <p className="text-loss" role="alert">{localIssue}</p>}
      <button className="analysis-button" disabled={!ready || Boolean(busy)} type="submit">
        {busy === "upload" && <LoaderCircle className="motion-safe:animate-spin" size={15} aria-hidden="true" />}
        {busy === "upload" ? "Проверка пакета…" : "Проверить пакет"}
      </button>
    </form>
    {issue && <p className="import-notice import-error" role="alert"><CircleAlert size={16} aria-hidden="true" />
      <span>{[issue.file, issue.line ? `строка ${issue.line}` : null, issue.field].filter(Boolean).join(" · ")}{(issue.file || issue.field) && ": "}{issue.detail}</span></p>}
    {notice && <p className="import-notice" role="status">{notice}</p>}
    {preview && <>
      <Preview preview={preview} />
      {preview.previewId && <section className="surface import-panel import-confirm" aria-labelledby="import-confirm" aria-busy={busy === "confirm"}>
        <h2 id="import-confirm" className="panel-title">2. Активация</h2>
        <label><input type="checkbox" checked={confirmed} disabled={Boolean(busy)} onChange={(event) => setConfirmed(event.currentTarget.checked)} /> Подтверждаю добавление всех смен пакета</label>
        <button type="button" className="decision-submit" disabled={!confirmed || Boolean(busy)} onClick={() => void activate()}>
          {busy === "confirm" ? "Активация…" : "Активировать пакет"}
        </button>
      </section>}
    </>}
  </>;
}

export function ImportHistoryList({ history }: { history: ImportHistory[] }) {
  return <section className="surface import-panel" aria-labelledby="import-history" id="import-history-panel">
    <h2 id="import-history" className="panel-title">История импорта</h2>
    {history.length === 0 ? <p className="import-muted" role="status">Импортированных смен пока нет. Исходные смены доступны в обзоре.</p> :
      <ul className="import-history">{history.map((entry) => <li key={entry.id}><details>
        <summary><strong>{entry.source}</strong> · {schedule.format(entry.activatedAt)} (UTC+05) · {entry.author}</summary>
        <p className="import-muted">Загружен {schedule.format(entry.createdAt)} · Активирован · {entry.outcome === "warnings" ? "С предупреждениями" : "Проверен"} · Схема {entry.schemaVersion}</p>
        <p className="technical import-hash">SHA-256 {entry.contentHash}</p>
        <ul className="import-registered-shifts">{entry.shifts.map((shift) => <li key={JSON.stringify([shift.machine_id, shift.shift_id])}>
          <a href={withContext("/", { machine: shift.machine_id, shift: shift.shift_id })}>{shift.machine_id} / {shift.shift_id}</a>
          <span>{sourceDate(shift.start)} · {sourceInterval(shift)} · {shift.product}</span>
        </li>)}</ul>
        <ul className="import-files-meta">{entry.files.map((file) => <li key={file.filename}>
          <code>{file.filename}</code><span>{countLabel(file.rows)} зап. · {sizeLabel(file.bytes)}</span>
        </li>)}</ul>
      </details></li>)}</ul>}
  </section>;
}
