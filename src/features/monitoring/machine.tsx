import { Component } from "react";
import type { ReactNode } from "react";
import type { MachineState } from "../../domain/types";
import type { Playback } from "./contracts";

export function equipmentLabel(state: MachineState | null, playback: Playback) {
  if (playback === "COMPLETED") return "Смена завершена";
  if (playback === "IDLE") return "Ожидание запуска";
  switch (state) {
    case "RUN": return "В работе";
    case "STOP": return "Остановка";
    case "BREAK": return "Плановый перерыв";
    case "NO_SIGNAL": return "Нет сигнала";
    default: return "Состояние недоступно";
  }
}

export function MachineSchematic({ state, playback }: { state: MachineState | null; playback: Playback }) {
  return (
    <svg className="machine-schematic" viewBox="18 12 396 112" role="img" aria-label="Термопластавтомат в эмуляции"
      data-cycle={state === "RUN" ? "mold" : undefined} data-playback={playback}>
      <path className="machine-steel" d="M39 110h353v10H39z" />
      <path className="machine-housing" d="M24 91h384v22H24z" />
      <path className="machine-housing" d="M43 24h174v67H43z" />
      <path className="machine-inset" d="M56 34h148v47H56z" />
      <path className="machine-detail" d="M57 44h146M57 70h146" />
      <g className="machine-moving">
        <path className="machine-steel" d="M77 50h22v14H77zM99 39h18v36H99z" />
        <path className="machine-inset" d="M117 48h11v18h-11z" />
      </g>
      <path className="machine-steel" d="M149 39h15v36h-15zM164 51h128v12H164zM310 31h20v19h-20zM353 62h20v29h-20z" />
      <path className="machine-housing" d="M286 44h61v26h-61zM299 14h42l-11 17h-20zM370 29h31v40h-31z" />
      <path className="machine-detail" d="M175 56h105M296 51v12m9-12v12m9-12v12m9-12v12m9-12v12M31 100h369M54 91v22m164-22v22m141-22v22" />
      <path className="machine-inset" d="M376 35h19v13h-19z" />
      <circle className="machine-signal" cx="387.5" cy="54" r="3" data-state={state ?? "IDLE"} />
    </svg>
  );
}

export function StaticMachine() {
  return <svg className="machine-schematic machine-fallback" viewBox="18 12 396 112" role="img" aria-label="ТПА, статическое изображение">
    <path className="machine-housing" d="M24 91h384v22H24zM43 24h174v67H43zM299 14h42l-11 17h-20zM370 29h31v40h-31z" />
    <path className="machine-inset" d="M56 34h148v47H56z" />
    <path className="machine-steel" d="M97 39h18v36H97zM149 39h15v36h-15zM217 51h130v12H217zM310 31h20v20h-20z" />
  </svg>;
}

export class MachineBoundary extends Component<{ children: ReactNode }, { unavailable: boolean }> {
  state = { unavailable: false };
  static getDerivedStateFromError() {
    return { unavailable: true };
  }
  render() {
    return this.state.unavailable ? <StaticMachine /> : this.props.children;
  }
}

export function MachinePanel({ state, playback }: { state: MachineState | null; playback: Playback }) {
  return (
    <section className="surface replay-machine" aria-labelledby="machine-heading">
      <div className="section-heading">
        <h2 id="machine-heading" className="panel-title">Состояние оборудования</h2>
        <span className="machine-running-state" data-state={state ?? "IDLE"}>{equipmentLabel(state, playback)}</span>
      </div>
      <MachineBoundary>
        <MachineSchematic state={state} playback={playback} />
      </MachineBoundary>
    </section>
  );
}
