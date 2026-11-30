import { useEffect, useRef, useState } from "react";
import type { StopAnalysis } from "../downtime-ai/analysis-schema";
import { CATEGORY_LABELS } from "../downtime-ai/contracts";
import type { AnalysisErrorCode, AnalyzeStopResponse, DowntimeCategory, StopLocator } from "../downtime-ai/contracts";
import type { StopSnapshot, StoredAnalysis } from "../downtime-decisions/contracts";

const ENDPOINT = "/api/stop-analysis";

const ERROR_TEXT: Record<AnalysisErrorCode, string> = {
  invalid_request: "Не удалось передать идентификатор остановки. Откройте её из журнала.",
  not_found: "Остановка отсутствует в текущих записях. Откройте её заново из журнала.",
  busy: "Другой анализ выполняется или только что завершился. Повторите через несколько секунд.",
  model_unavailable: "Локальная модель недоступна. Можно разобрать источники вручную и повторить анализ позже.",
  timeout: "Истекло время ожидания ответа модели.",
  invalid_result: "Модель не вернула корректный результат. Рекомендация отсутствует.",
  evidence_too_large: "Источники превышают допустимый объём для локального анализа. Доступен ручной разбор.",
  internal_error: "Не удалось выполнить анализ. Повторите попытку.",
  unauthorized: "Сеанс завершён. Войдите повторно.",
  forbidden: "Недостаточно прав для запроса анализа.",
  rate_limited: "Достигнут лимит запросов анализа. Повторите попытку позже.",
};

const STATUS_TEXT: Record<StopAnalysis["status"], string> = {
  consistent: "Данные согласуются",
  conflicting: "Противоречивые данные",
  insufficient: "Недостаточно данных",
  needs_clarification: "Требуется уточнение",
};

type AnalysisState =
  | { phase: "idle" | "loading" }
  | { phase: "error"; error: AnalysisErrorCode };

export function StopAnalysisSection({ locator, stored, permitted, disabled, onSnapshot, onUseDraft, onRunning }: {
  locator: StopLocator;
  stored: StoredAnalysis | null;
  permitted: boolean;
  disabled: boolean;
  onSnapshot: (snapshot: StopSnapshot) => void;
  onUseDraft?: (category: DowntimeCategory) => void;
  onRunning: (running: boolean) => void;
}) {
  const [availability, setAvailability] = useState<boolean | null>(null);
  const [state, setState] = useState<AnalysisState>({ phase: "idle" });
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!permitted) return;
    const scope = new AbortController();
    async function refreshAvailability() {
      let available = false;
      try {
        const response = await fetch(ENDPOINT, {
          cache: "no-store", signal: AbortSignal.any([scope.signal, AbortSignal.timeout(4000)]),
        });
        if (response.status === 401 && !scope.signal.aborted) {
          window.location.replace("/login");
          return;
        }
        if (response.ok) available = (await response.json()).available === true;
      } catch {
        // A failed health request is shown as unavailable.
      }
      if (!scope.signal.aborted) setAvailability(available);
    }
    void refreshAvailability();
    const timer = window.setInterval(refreshAvailability, 12_000);
    return () => {
      scope.abort();
      active.current?.abort();
      window.clearInterval(timer);
    };
  }, [permitted]);

  async function startAnalysis() {
    if (!permitted || active.current) return;
    const request = new AbortController();
    const deadline = AbortSignal.timeout(125_000);
    active.current = request;
    onRunning(true);
    setState({ phase: "loading" });
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(locator),
        signal: AbortSignal.any([request.signal, deadline]),
      });
      if (response.status === 401 && !request.signal.aborted) {
        window.location.replace("/login");
        return;
      }
      const result: AnalyzeStopResponse = await response.json();
      if (request.signal.aborted) return;
      if (response.ok && result.ok && result.snapshot) {
        setAvailability(true);
        onSnapshot(result.snapshot);
        setState({ phase: "idle" });
      } else {
        const error = result.ok === false && Object.hasOwn(ERROR_TEXT, result.error) ? result.error : "internal_error";
        if (error === "model_unavailable") setAvailability(false);
        setState({ phase: "error", error });
      }
    } catch {
      if (!request.signal.aborted) {
        setState({ phase: "error", error: deadline.aborted ? "timeout" : "internal_error" });
      }
    } finally {
      if (active.current === request) active.current = null;
      if (!request.signal.aborted) onRunning(false);
    }
  }

  return (
    <section className="stop-analysis" aria-labelledby="analysis-heading">
      <header className="stop-analysis-heading">
        <h3 id="analysis-heading">ИИ-анализ</h3>
        {permitted && <p className="model-status" data-model-state={availability === null ? "checking" : availability ? "available" : "unavailable"} role="status">
          {availability === null ? "Проверка локального ИИ…" : availability ? "Локальный ИИ доступен" : "Локальный ИИ недоступен"}
        </p>}
      </header>
      {permitted && <div className="analysis-action">
        <button type="button" className="analysis-button" disabled={disabled || state.phase === "loading"} onClick={startAnalysis}>
          {stored || state.phase === "error" ? "Повторить анализ" : "Проанализировать остановку"}
        </button>
        <div className="analysis-progress" role="status">
          {state.phase === "idle" && !stored && !disabled && "Анализ не запущен"}
          {state.phase === "loading" && "Анализ источников…"}
        </div>
      </div>}
      {state.phase === "error" && <p className="analysis-error" role="alert">{ERROR_TEXT[state.error]}</p>}
      {stored && <AnalysisResult analysis={stored.analysis} onUseDraft={onUseDraft} />}
      {!permitted && !stored && <p className="analysis-progress">Сохранённого анализа нет.</p>}
    </section>
  );
}

function AnalysisResult({ analysis, onUseDraft }: { analysis: StopAnalysis; onUseDraft?: (category: DowntimeCategory) => void }) {
  const category = analysis.category;
  return (
    <section className="analysis-result" aria-labelledby="recommendation-heading" data-analysis-status={analysis.status}>
      <div className="recommendation-heading">
        <h4 id="recommendation-heading">Рекомендация ИИ</h4>
        <span role="status" className="analysis-result-status">{STATUS_TEXT[analysis.status]}</span>
      </div>
      <p className="analysis-category">{category === null ? "Категория не определена" : CATEGORY_LABELS[category]}</p>
      <p>{analysis.explanation}</p>
      {analysis.evidenceReferences.length > 0 && (
        <details className="analysis-details">
          <summary>Ссылки на источники ({analysis.evidenceReferences.length})</summary>
          <ul>
            {analysis.evidenceReferences.map((item) => (
              <li key={JSON.stringify([item.source, item.recordId])}>
                <code>{item.recordId}</code> · {item.explanation}
              </li>
            ))}
          </ul>
        </details>
      )}
      {analysis.discrepancies.length > 0 && (
        <div className="analysis-details">
          <h5>Расхождения и замечания</h5>
          <ul>{analysis.discrepancies.map((text, index) => <li key={index}>{text}</li>)}</ul>
          <p className="analysis-caveat">Утверждения из свободного текста требуют проверки.</p>
        </div>
      )}
      {analysis.clarificationQuestion && (
        <div className="analysis-question"><h5>Вопрос для уточнения</h5><p>{analysis.clarificationQuestion}</p></div>
      )}
      {category !== null && onUseDraft && (
        <button type="button" className="analysis-button analysis-draft-button" onClick={() => onUseDraft(category)}>
          Перенести в черновик
        </button>
      )}
    </section>
  );
}
