import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { StopEvidence } from "@/domain/investigation";
import type { Shift } from "@/domain/types";
import { durationLabel, sourceClock, sourceDate, sourceInterval, sourceZone } from "./presentation";

const categories = [
  { value: "breakdown", label: "Поломка" },
  { value: "setup", label: "Переналадка" },
  { value: "raw_material_wait", label: "Ожидание сырья" },
  { value: "other", label: "Иное" },
] as const;

export function StopPanel({ stop, shift, onClose }: { stop: StopEvidence; shift: Shift; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      closeRef.current?.focus();
    }
  }, []);

  return (
    <dialog ref={dialogRef} className="stop-panel" onClose={onClose} aria-labelledby="stop-panel-title">
      <header className="stop-panel-header">
        <div>
          <p className="stop-panel-context">{shift.machine_id}<span aria-hidden="true">/</span>Смена {shift.shift_id}</p>
          <h2 id="stop-panel-title">Разбор остановки</h2>
        </div>
        <button ref={closeRef} className="icon-button" type="button" aria-label="Закрыть разбор" onClick={() => dialogRef.current?.close()}>
          <X size={21} />
        </button>
      </header>
      <div className="stop-panel-body">
        <section className="interval-summary" aria-label="Интервал остановки">
          <div>
            <p className="interval-value">{sourceInterval(stop)}</p>
            <p className="interval-meta">{sourceDate(stop.start)} · {sourceZone(stop.start)}</p>
          </div>
          <div>
            <p className="stop-duration">{durationLabel(stop.durationSeconds)}</p>
            <p className="interval-meta">Зарегистрировано · <code>{stop.recordId}</code></p>
          </div>
        </section>

        <EvidenceSection title="Сообщения контроллера" filename="messages.csv"
          empty={stop.messages.length === 0 ? "В границах остановки сообщений контроллера нет." : undefined}>
          {stop.messages.map((message) => (
            <li key={message.record_id}>
              <div className="evidence-meta"><time dateTime={message.time.source}>{sourceClock(message.time, true)} {sourceZone(message.time)}</time><code>{message.record_id}</code></div>
              <p>{message.message}</p>
            </li>
          ))}
        </EvidenceSection>
        <EvidenceSection title="Заметки мастера" filename="notes.csv"
          empty={stop.notes.length === 0 ? "Нет заметок с пересечением интервала остановки." : undefined}>
          {stop.notes.map((note) => (
            <li key={note.record_id}>
              <div className="evidence-meta">
                <span><time dateTime={note.start.source}>{sourceClock(note.start, true)}</time>–<time dateTime={note.end.source}>{sourceClock(note.end, true)}</time> {sourceZone(note.start)}</span>
                <code>{note.record_id}</code>
              </div>
              <p>{note.comment}</p>
            </li>
          ))}
        </EvidenceSection>

        <section className="analysis-preview" aria-labelledby="analysis-preview-title">
          <h3 id="analysis-preview-title">ИИ-анализ</h3>
          <p>Не подключён · этап 3</p>
        </section>
        <fieldset className="category-fieldset" disabled aria-describedby="category-help">
          <legend>Решение мастера</legend>
          <div className="category-grid">
            {categories.map(({ value, label }) => (
              <label key={value}><input type="radio" name="stop-category" value={value} />{label}</label>
            ))}
          </div>
          <p id="category-help">Подтверждение и сохранение решений — на этапе 3.</p>
        </fieldset>
      </div>
    </dialog>
  );
}

function EvidenceSection({ title, filename, empty, children }: {
  title: string;
  filename: string;
  empty?: string;
  children: ReactNode;
}) {
  return (
    <section className="evidence-section" aria-label={title}>
      <header>
        <h3>{title}</h3>
        <code>{filename}</code>
      </header>
      {empty ? <p className="evidence-empty">{empty}</p> : <ul>{children}</ul>}
    </section>
  );
}
