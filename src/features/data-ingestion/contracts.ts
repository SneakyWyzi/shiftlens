import type { ShiftCsvFile } from "@/domain/csv-contract";
import type { ShiftKey, SourceTime } from "@/domain/types";

export const IMPORT_LIMITS = {
  fileBytes: 1024 * 1024, packageBytes: 2 * 1024 * 1024, multipartOverhead: 32 * 1024,
  rows: 20_000, shifts: 30, pending: 8, pendingPerAuthor: 2, minutes: 30,
  registryShifts: 200, registryBytes: 32 * 1024 * 1024, registryRows: 100_000,
} as const;

export interface ImportIssue {
  detail: string;
  file?: ShiftCsvFile;
  line?: number;
  field?: string;
}

export interface ImportFileInfo {
  filename: ShiftCsvFile;
  bytes: number;
  rows: number;
}

export interface ImportShift extends ShiftKey {
  product: string;
  start: SourceTime;
  end: SourceTime;
}

export interface ImportedShiftProvenance {
  packageId: string;
  contentHash: string;
  packageSchemaVersion: number;
  activatedAt: string;
}

export interface PreviewShift extends ImportShift {
  oee: number | null;
  availability: number | null;
  performance: number | null;
  quality: number | null;
  coverage: number;
  warnings: string[];
  conflict: "participant" | "imported" | null;
}

export interface ImportPreview {
  previewId: string | null;
  contentHash: string;
  expiresAt: number | null;
  existingId: string | null;
  files: ImportFileInfo[];
  shifts: PreviewShift[];
  machines: number;
  rows: number;
  source: string;
}

export interface ImportHistory {
  id: string;
  author: string;
  source: string;
  contentHash: string;
  schemaVersion: number;
  outcome: "valid" | "warnings";
  createdAt: number;
  activatedAt: number;
  files: ImportFileInfo[];
  shifts: ImportShift[];
}
