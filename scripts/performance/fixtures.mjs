export const filenames = ["shifts.csv", "planned_breaks.csv", "states.csv", "messages.csv", "notes.csv", "quality.csv", "cycles.csv"];

const headers = [
  "machine_id,shift_id,product,start,end,planned_seconds,ideal_cycle_s,active_cavities,target_good",
  "machine_id,shift_id,start,end", "machine_id,shift_id,record_id,start,end,state",
  "machine_id,shift_id,record_id,time,message", "machine_id,shift_id,record_id,start,end,comment",
  "machine_id,shift_id,scope,produced,rejected", "machine_id,shift_id,cycle_no,end,duration_s,produced",
];

const stops = [30, 90, 150, 280, 350, 425].map((minute) => [minute * 60, (minute + 15) * 60, "STOP"]);
const pause = [240 * 60, 270 * 60, "BREAK"];
const downtime = [...stops, pause].sort(([a], [b]) => a - b);
const running = 360 * 60;

export function benchmarkKey(index) {
  return { machine_id: `BENCH-TPA-${String(index % 8 + 1).padStart(2, "0")}`, shift_id: `PB-${String(index + 1).padStart(4, "0")}` };
}

export function csvPackage(first, count) {
  const files = headers.map(header => [header]);
  for (let number = first; number < first + count; number++) {
    const { machine_id, shift_id } = benchmarkKey(number);
    const key = `${machine_id},${shift_id}`;
    const day = new Date(Date.UTC(2027, 0, number + 1)).toISOString().slice(0, 10);
    const at = (seconds) => `${day}T${new Date((8 * 3600 + seconds) * 1000).toISOString().slice(11, 19)}+05:00`;
    const runs = [];
    let cursor = 0;
    let segment = 0;
    let stop = 0;
    const state = (start, end, type, record) => files[2].push(`${key},${record},${at(start)},${at(end)},${type}`);
    const run = (start, end) => { runs.push([start, end]); state(start, end, "RUN", `${shift_id}-R${segment++}`); };
    files[0].push(`${key},Синтетическая деталь ${number % 4 + 1},${at(0)},${at(28800)},27000,48,2,850`);
    files[1].push(`${key},${at(pause[0])},${at(pause[1])}`);
    for (const [start, end, type] of downtime) {
      run(cursor, start);
      if (type === "STOP") {
        state(start, end, type, `${shift_id}-D${stop}`);
        files[3].push(`${key},${shift_id}-A${stop}a,${at(start + 5)},Сигнал: давление ниже порога на синтетической линии`);
        files[3].push(`${key},${shift_id}-A${stop}b,${at(end - 20)},Контрольный замер после восстановления синтетического узла`);
        files[4].push(`${key},${shift_id}-N${stop},${at(start + 10)},${at(end)},Устранили утечку и проверили соединение перед пуском`);
        stop++;
      } else state(start, end, type, `${shift_id}-B0`);
      cursor = end;
    }
    run(cursor, 28800);
    files[5].push(`${key},whole_shift,840,${14 + number % 8}`);
    let span = 0;
    let range = 0;
    let previous = 0;
    for (let cycle = 1; cycle <= 420; cycle++) {
      const effective = Math.floor(running * cycle / 420);
      while (effective - span > runs[range][1] - runs[range][0]) {
        span += runs[range][1] - runs[range][0];
        range++;
      }
      files[6].push(`${key},${cycle},${at(runs[range][0] + effective - span)},${effective - previous},2`);
      previous = effective;
    }
  }
  return Object.fromEntries(filenames.map((name, index) => [name, `\ufeff${files[index].join("\n")}\n`]));
}
