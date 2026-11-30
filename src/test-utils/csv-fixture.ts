import { parse } from "csv-parse/sync";

export function fixtureRecords(source: string): string[] {
  // Raw logical records preserve quotes and newlines inside fields. csv-parse
  // omits the final LF from each raw record, so remove a residual CR as well.
  // The sync parser's types only describe wrapped records with columns enabled.
  const records = parse(source, { bom: true, raw: true }) as unknown as { raw: string }[];
  return records.map(({ raw }) => raw.replace(/\r$/, ""));
}

export function fixtureCsv(records: string[], delimiter: "\n" | "\r\n" = "\n"): string {
  return [...records, ""].join(delimiter);
}

export function appendFixtureRecords(source: string, ...records: string[]): string {
  const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
  return bom + fixtureCsv([...fixtureRecords(source), ...records]);
}
