export async function readBoundedJson(message: Request | Response, maxBytes: number, timeoutMs = 10_000): Promise<unknown> {
  if (!message.body || Number(message.headers.get("content-length")) > maxBytes) {
    void message.body?.cancel().catch(() => {});
    throw new Error("Invalid body size");
  }

  let size = 0;
  let text = "";
  const reader = message.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = "signal" in message ? AbortSignal.any([message.signal, deadline]) : deadline;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("Body too large");
      text += decoder.decode(value, { stream: true });
    }
    signal.throwIfAborted();
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
