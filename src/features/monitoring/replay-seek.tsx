import { useRef, useState } from "react";
import type { PointerEvent } from "react";
import type { Projection } from "./projection";
import { virtualClock } from "./live-timeline";

const seekKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"]);
type Gesture = { startValue: number; target: number; revision: number; pointer: number | null };
type Preview = { value: number; revision: number; pending?: boolean };

export function ReplaySeek({ projection, revision, disabled, busy, onSeek }: {
  projection: Projection | null;
  revision: number;
  disabled: boolean;
  busy: boolean;
  onSeek: (time: number) => Promise<boolean>;
}) {
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const selected = preview?.revision === revision ? preview : null;
  const blocked = disabled || busy || Boolean(selected?.pending);
  const start = projection?.start.epochMs ?? 0;
  const end = projection?.end.epochMs ?? 1;
  const value = selected?.value ?? (projection ? start + Math.floor((projection.virtualMs - start) / 1000) * 1000 : start);
  const displayTime = projection ? virtualClock(value, projection.start) : "—";

  function positionAtPointer(event: PointerEvent<HTMLInputElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (event.clientX - left - 7) / Math.max(1, width - 14)));
    return Math.min(end, start + Math.round(fraction * (end - start) / 1000) * 1000);
  }

  function begin(startValue: number, pointer: number | null) {
    gesture.current = { startValue, target: startValue, revision, pointer };
    setPreview({ value: startValue, revision });
  }

  function showPointerPosition(event: PointerEvent<HTMLInputElement>) {
    const editing = gesture.current;
    if (editing?.pointer !== event.pointerId) return;
    editing.target = positionAtPointer(event);
    setPreview({ value: editing.target, revision: editing.revision });
  }

  function cancel() {
    if (!gesture.current) return;
    gesture.current = null;
    setPreview(null);
  }

  function commit(target: number) {
    const editing = gesture.current;
    gesture.current = null;
    if (blocked || (editing && (editing.revision !== revision || editing.startValue === target))) {
      setPreview(null);
      return;
    }
    const position = { value: target, revision, pending: true };
    setPreview(position);
    void onSeek(target).then((accepted) => {
      if (!accepted) setPreview((current) => current === position ? null : current);
    });
  }

  return (
    <label className="replay-seek">
      <span className="replay-seek-label"><span>Позиция смены</span><strong>{displayTime}</strong></span>
      <input type="range" aria-label="Позиция смены" aria-valuetext={displayTime} aria-disabled={blocked}
        min={start} max={end} step={projection ? 1000 : 1} value={value} disabled={disabled || !projection}
        onPointerDown={(event) => {
          event.preventDefault();
          if (blocked || event.button !== 0 || !event.isPrimary) return;
          begin(event.currentTarget.valueAsNumber, event.pointerId);
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          showPointerPosition(event);
        }}
        onPointerMove={showPointerPosition}
        onPointerUp={(event) => {
          if (gesture.current?.pointer === event.pointerId) commit(gesture.current.target);
        }}
        onPointerCancel={(event) => {
          if (gesture.current?.pointer === event.pointerId) cancel();
        }}
        onLostPointerCapture={(event) => {
          if (gesture.current?.pointer === event.pointerId) cancel();
        }}
        onKeyDown={(event) => {
          if (!seekKeys.has(event.key)) return;
          if (blocked || gesture.current?.pointer != null) {
            event.preventDefault();
            return;
          }
          if (!gesture.current) begin(event.currentTarget.valueAsNumber, null);
        }}
        onKeyUp={(event) => {
          if (seekKeys.has(event.key) && gesture.current?.pointer === null) commit(event.currentTarget.valueAsNumber);
        }}
        onBlur={() => { if (gesture.current?.pointer === null) cancel(); }}
        onChange={(event) => {
          if (blocked) return;
          const next = event.currentTarget.valueAsNumber;
          if (!gesture.current) commit(next);
          else if (gesture.current.pointer === null) setPreview({ value: next, revision: gesture.current.revision });
        }}
      />
      {projection && <span className="replay-seek-range">
        <span>{virtualClock(start, projection.start, false)}</span><span>{virtualClock(end, projection.end, false)}</span>
      </span>}
    </label>
  );
}
