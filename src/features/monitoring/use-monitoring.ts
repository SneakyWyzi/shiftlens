import { useEffect, useState } from "react";
import type { ReplayAction, ReplayFrame } from "./contracts";

export function mergeReplayFrame(previous: ReplayFrame | null, next: ReplayFrame): ReplayFrame {
  if (!previous || next.runId !== previous.runId) return next;
  if (next.revision > previous.revision) return next;
  if (next.revision < previous.revision) return previous;
  if (next.sequence < previous.sequence) return previous;
  return { ...next, events: [...previous.events, ...next.events.filter(({ sequence }) => sequence > previous.sequence)] };
}

export function useMonitoring() {
  const [frame, setFrame] = useState<ReplayFrame | null>(null);
  const [connected, setConnected] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState("");
  const [connection, setConnection] = useState(0);

  useEffect(() => {
    const stream = new EventSource("/api/monitoring");
    const abort = new AbortController();
    stream.addEventListener("snapshot", (message: MessageEvent<string>) => {
      const next = JSON.parse(message.data) as ReplayFrame;
      setFrame((previous) => mergeReplayFrame(previous, next));
      setConnected(true);
    });
    stream.addEventListener("expired", () => {
      stream.close();
      window.location.replace("/login");
    });
    stream.onerror = () => {
      setConnected(false);
      if (stream.readyState !== EventSource.CLOSED) return;
      void fetch("/api/monitoring?session=1", { signal: abort.signal }).then((response) => {
        if (response.status === 401) window.location.replace("/login");
      }).catch(() => {});
    };
    return () => {
      abort.abort();
      stream.close();
    };
  }, [connection]);

  async function control(action: ReplayAction) {
    setRequesting(true);
    setError("");
    try {
      const response = await fetch("/api/monitoring", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
      });
      if (response.status === 401) window.location.replace("/login");
      else if (!response.ok) setError(response.status === 403 ? "Управление доступно мастеру, запустившему эмуляцию."
        : response.status === 409 ? "Состояние эмуляции изменилось. Повторите действие." : "Не удалось выполнить действие.");
      return response.ok;
    } catch {
      setError("Не удалось связаться с сервером.");
      return false;
    } finally {
      setRequesting(false);
    }
  }

  function reconnect() {
    setConnected(false);
    setConnection((value) => value + 1);
  }

  return { frame, connected, requesting, error, control, reconnect };
}
