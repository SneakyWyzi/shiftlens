import { expect, it } from "vitest";
import { readBoundedJson } from "./bounded-json";

it("cancels an incomplete JSON body at the deadline and releases its reader", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"a":')); },
    cancel() { cancelled = true; },
  });
  await expect(readBoundedJson(new Response(stream), 20, 25)).rejects.toMatchObject({ name: "TimeoutError" });
  expect(cancelled).toBe(true);
  expect(stream.locked).toBe(false);
});

it("cancels an outstanding body read when the requester disconnects", async () => {
  const abort = new AbortController();
  const stream = new ReadableStream<Uint8Array>({});
  const request = new Request("http://127.0.0.1/", { method: "POST", body: stream, duplex: "half", signal: abort.signal } as RequestInit);
  const reading = readBoundedJson(request, 20);
  abort.abort();
  await expect(reading).rejects.toMatchObject({ name: "AbortError" });
  expect(stream.locked).toBe(false);
});
