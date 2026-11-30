import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Shift } from "@/domain/types";
import { can, ROLE_LABELS } from "../auth/permissions";
import type { Role } from "../auth/permissions";
import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import type { DowntimeCategory } from "../downtime-ai/contracts";
import { explanationRequired, locateStop, meaningfulExplanation } from "../downtime-decisions/contracts";
import type { DecisionErrorCode, DecisionInput, InvestigationEvidence, InvestigationReadResponse, InvestigationResponse, StopSnapshot, StopSummary } from "../downtime-decisions/contracts";
import { InvestigationStatus } from "./downtime";
import { durationLabel, sourceClock, sourceDate, sourceInterval, sourceZone } from "./presentation";
import type { StopListItem } from "./presentation";
import { StopAnalysisSection } from "./stop-analysis";

const ENDPOINT = "/api/stop-investigation";
const decisionErrors: Record<DecisionErrorCode, string> = {
  invalid_request: "Проверьте содержание и длину введённых полей.",
  not_found: "В текущих данных эта остановка отсутствует.",
  invalid_reference: "Анализ обновился. Загрузите актуальные данные и проверьте черновик.",
  source_changed: "Исходные записи изменились. Обновите страницу и сверьте источники.",
  revision_conflict: "Решение уже изменилось. Загрузите актуальную версию перед сохранением.",
  explanation_required: "Укажите обоснование выбранной категории.",
  clarification_not_allowed: "Ответ можно сохранить вместе с актуальным вопросом ИИ.",
  internal_error: "Не удалось обратиться к журналу решений. Повторите попытку.",
  unauthorized: "Сеанс завершён. Войдите повторно.",
  forbidden: "Недостаточно прав для этого действия.",
};

export function StopPanel({ stop, shift, role, evidenceFingerprint, onClose, onSummary }: {
  stop: StopListItem;
  shift: Shift;
  role: Role;
  evidenceFingerprint?: string;
  onClose: () => void;
  onSummary: (summary: StopSummary) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const decisionRef = useRef<HTMLFieldSetElement>(null);
  const requestScope = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const [snapshot, setSnapshot] = useState<StopSnapshot | null>(null);
  const [evidence, setEvidence] = useState<InvestigationEvidence | null>(null);
  const [draft, setDraft] = useState<DowntimeCategory | null>(null);
  const [explanation, setExplanation] = useState("");
  const [answer, setAnswer] = useState("");
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: DecisionErrorCode } | null>(null);
  const locator = locateStop(shift, stop.recordId);
  const query = new URLSearchParams({ ...locator }).toString();
  const current = snapshot?.decision ?? null;
  const latest = snapshot?.latestAnalysis ?? null;
  const question = latest?.analysis.clarificationQuestion;
  const canDecide = can(role, "decide");
  const needsExplanation = draft ? explanationRequired(draft, current, latest?.analysis ?? null) : false;
  const hasChanges = !current || draft !== current.category
    || explanation.trim() !== current.explanation
    || (question && answer.trim() !== current.clarificationAnswer);
  const blocked = feedback?.error && ["source_changed", "invalid_reference", "revision_conflict"].includes(feedback.error);
  const canSave = canDecide && snapshot && snapshot.fingerprint === evidenceFingerprint && draft && hasChanges && !saving && !analyzing && !blocked
    && (!needsExplanation || (meaningfulExplanation(explanation) && !(current?.category !== draft && current?.explanation === explanation.trim())));

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      closeRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    const scope = new AbortController();
    requestScope.current = scope;
    async function load() {
      try {
        const response = await fetch(`${ENDPOINT}?${query}`, { cache: "no-store", signal: scope.signal });
        if (response.status === 401 && !scope.signal.aborted) {
          window.location.replace("/login");
          return;
        }
        const result: InvestigationReadResponse = await response.json();
        if (scope.signal.aborted) return;
        if (result.ok) {
          if (result.snapshot.fingerprint !== evidenceFingerprint) {
            setFeedback({ error: "source_changed", text: decisionErrors.source_changed });
            return;
          }
          setSnapshot(result.snapshot);
          setEvidence(result.evidence);
          const { decision, latestAnalysis } = result.snapshot;
          setDraft(decision?.category ?? null);
          setExplanation(decision?.explanation ?? "");
          setAnswer(decision && decision.analysisId === latestAnalysis?.id ? decision.clarificationAnswer : "");
          setFeedback(null);
        } else {
          setFeedback({ error: result.error, text: decisionErrors[result.error] });
        }
      } catch {
        if (!scope.signal.aborted) setFeedback({ error: "internal_error", text: decisionErrors.internal_error });
      }
    }
    void load();
    return () => scope.abort();
  }, [evidenceFingerprint, query, reload]);

  function chooseCategory(category: DowntimeCategory) {
    setDraft(category);
    if (current && explanation === current.explanation && category !== current.category) setExplanation("");
    if (!blocked) setFeedback(null);
  }

  async function save() {
    if (!canSave || !snapshot || !draft || savingRef.current || !requestScope.current) return;
    const signal = requestScope.current.signal;
    const payload: DecisionInput = {
      ...locator, fingerprint: snapshot.fingerprint, expectedRevision: current?.revision ?? 0,
      category: draft, analysisId: latest?.id ?? null, explanation, clarificationAnswer: question ? answer : "",
    };
    savingRef.current = true;
    setSaving(true);
    setFeedback(null);
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal,
      });
      if (response.status === 401 && !signal.aborted) {
        window.location.replace("/login");
        return;
      }
      const result: InvestigationResponse = await response.json();
      if (signal.aborted) return;
      if (result.ok) {
        setSnapshot(result.snapshot);
        setExplanation(result.snapshot.decision?.explanation ?? "");
        setAnswer(result.snapshot.decision?.clarificationAnswer ?? "");
        onSummary(result.snapshot.summary);
        setFeedback({ text: current ? "Изменение сохранено" : "Решение подтверждено" });
      } else {
        setFeedback({ error: result.error, text: decisionErrors[result.error] });
      }
    } catch {
      if (!signal.aborted) setFeedback({ error: "internal_error", text: decisionErrors.internal_error });
    } finally {
      savingRef.current = false;
      if (!signal.aborted) setSaving(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="stop-panel" onClose={onClose} aria-labelledby="stop-panel-title">
      <div className="stop-panel-layout">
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
            {snapshot && <p className="incident-status"><InvestigationStatus summary={snapshot.summary} /></p>}
          </div>
          <div>
            <p className="stop-duration">{durationLabel(stop.durationSeconds)}</p>
            <p className="interval-meta">Зарегистрировано · <code>{stop.recordId}</code></p>
          </div>
        </section>

        {evidence && <>
        <EvidenceSection title="Сообщения контроллера" filename="messages.csv"
          empty={evidence.messages.length === 0 ? "В границах остановки сообщений контроллера нет." : undefined}>
          {evidence.messages.map((message) => (
            <li key={message.record_id}>
              <div className="evidence-meta"><time dateTime={message.time.source}>{sourceClock(message.time, true)} {sourceZone(message.time)}</time><code>{message.record_id}</code></div>
              <p>{message.message}</p>
            </li>
          ))}
        </EvidenceSection>
        <EvidenceSection title="Заметки мастера" filename="notes.csv"
          empty={evidence.notes.length === 0 ? "Нет заметок с пересечением интервала остановки." : undefined}>
          {evidence.notes.map((note) => (
            <li key={note.record_id}>
              <div className="evidence-meta">
                <span><time dateTime={note.start.source}>{sourceClock(note.start, true)}</time>–<time dateTime={note.end.source}>{sourceClock(note.end, true)}</time> {sourceZone(note.start)}</span>
                <code>{note.record_id}</code>
              </div>
              <p>{note.comment}</p>
            </li>
          ))}
        </EvidenceSection>
        </>}

        {snapshot?.summary.status === "stale" && <p className="analysis-error">Источники изменились. Прежнее решение доступно в истории. Для текущих записей требуется новое подтверждение.</p>}
        <StopAnalysisSection locator={locator} stored={latest} permitted={can(role, "analyze")} disabled={!snapshot || saving || Boolean(blocked)}
          onUseDraft={canDecide ? (category) => {
            chooseCategory(category);
            decisionRef.current?.querySelector<HTMLInputElement>(`input[name="stop-category"][value="${category}"]`)?.focus();
          } : undefined} onRunning={setAnalyzing} onSnapshot={(next) => {
            if (next.fingerprint !== evidenceFingerprint) {
              setFeedback({ error: "source_changed", text: decisionErrors.source_changed });
              return;
            }
            if (question !== next.latestAnalysis?.analysis.clarificationQuestion) setAnswer("");
            setSnapshot(next);
            onSummary(next.summary);
          }} />
        {canDecide ? <fieldset ref={decisionRef} className="category-fieldset" disabled={!snapshot || saving} aria-describedby="category-help">
          <legend>Решение мастера</legend>
          {current && <p className="current-decision">
            <strong>{CATEGORY_LABELS[current.category]}</strong> · версия {current.revision} · <time dateTime={current.updatedAt}>{eventTime(current.updatedAt)}</time>
          </p>}
          {current?.clarificationAnswer && current.analysisId !== latest?.id && (
            <p className="current-decision">Сохранённый ответ: {current.clarificationAnswer}</p>
          )}
          <div className="category-grid">
            {(Object.keys(CATEGORY_LABELS) as DowntimeCategory[]).map((category) => (
              <label key={category}>
                <input type="radio" name="stop-category" value={category} checked={draft === category} onChange={() => chooseCategory(category)} />
                {CATEGORY_LABELS[category]}
              </label>
            ))}
          </div>
          {question && <label className="decision-field">
            Ответ на уточняющий вопрос
            <textarea maxLength={1200} rows={2} value={answer} onChange={(event) => setAnswer(event.target.value)} />
          </label>}
          <label className="decision-field">
            <span>Обоснование решения {needsExplanation && <small>· обязательно</small>}</span>
            <textarea maxLength={1000} rows={2} value={explanation} required={needsExplanation} onChange={(event) => setExplanation(event.target.value)} />
          </label>
          <p id="category-help">{needsExplanation ? "Укажите причину, опираясь на источники или уточнение." : "Категория учитывается в итогах после подтверждения."}</p>
        </fieldset> : <section className="read-only-decision" aria-label="Решение мастера">
          <h3>Решение мастера</h3>
          {current ? <>
            <p><strong>{CATEGORY_LABELS[current.category]}</strong> · версия {current.revision}</p>
            {current.explanation && <p>{current.explanation}</p>}
            {current.clarificationAnswer && <p><strong>Ответ мастера:</strong> {current.clarificationAnswer}</p>}
          </> : <p>Подтверждённого решения нет.</p>}
          <p className="interval-meta">Только просмотр</p>
        </section>}
        {snapshot && <DecisionHistory snapshot={snapshot} />}
      </div>
      {(canDecide || !snapshot || feedback) && <footer className="decision-actions">
        {feedback && <p role={feedback.error ? "alert" : "status"} data-error={Boolean(feedback.error)}>{feedback.text}</p>}
        {!snapshot && !feedback && <p role="status">Загрузка решения…</p>}
        <div>
          {(blocked || (!snapshot && feedback)) && feedback?.error !== "source_changed" && (
            <button type="button" className="analysis-button" onClick={() => {
              setSnapshot(null);
              setFeedback(null);
              setReload((version) => version + 1);
            }}>Загрузить актуальное</button>
          )}
          {canDecide && <button type="button" className="decision-submit" disabled={!canSave} onClick={save}>
            {saving ? "Сохранение…" : current ? "Сохранить изменение" : "Подтвердить решение"}
          </button>}
        </div>
      </footer>}
      </div>
    </dialog>
  );
}

const auditTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium", timeZone: "UTC" });

function eventTime(timestamp: string) {
  return `${auditTime.format(new Date(timestamp))} UTC`;
}

export function DecisionHistory({ snapshot }: { snapshot: StopSnapshot }) {
  return (
    <details className="decision-history">
      <summary>История решений ({snapshot.history.length})</summary>
      {snapshot.history.length === 0 ? <p>Решений пока нет.</p> : (
        <ol>{snapshot.history.map((event) => {
          const analysis = snapshot.analyses.find(({ id }) => id === event.analysisId);
          return (
            <li key={event.id}>
              <div className="history-heading">
                <strong>{event.previousCategory ? `${CATEGORY_LABELS[event.previousCategory]} → ` : ""}{CATEGORY_LABELS[event.category]}</strong>
                <span>Версия {event.revision}{event.fingerprint !== snapshot.fingerprint ? " · прежние исходные данные" : ""}</span>
              </div>
              <p className="history-meta"><time dateTime={event.createdAt}>{eventTime(event.createdAt)}</time> · {event.actorLabel}
                {event.actorRole && ` · ${ROLE_LABELS[event.actorRole]}`}</p>
              {event.explanation && <p>{event.explanation}</p>}
              {event.clarificationQuestion && <p><strong>Вопрос ИИ:</strong> {event.clarificationQuestion}</p>}
              {event.clarificationAnswer && <p><strong>Ответ мастера:</strong> {event.clarificationAnswer}</p>}
              {analysis && <details className="analysis-details"><summary>Связанный анализ · {analysis.model}</summary>
                <p>{analysis.analysis.explanation}</p>
              </details>}
            </li>
          );
        })}</ol>
      )}
    </details>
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
