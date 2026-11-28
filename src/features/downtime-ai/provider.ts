import type { AnalysisErrorCode } from "./contracts";

export interface AnalysisCompletion {
  readonly system: string;
  readonly evidenceJson: string;
  readonly schema: object;
}

export interface AnalysisProvider {
  isAvailable(): Promise<boolean>;
  complete(input: AnalysisCompletion, signal?: AbortSignal): Promise<string>;
}

export class AnalysisError extends Error {
  constructor(readonly code: AnalysisErrorCode) {
    super(code);
  }
}
