/** Base class for session-capture worker errors with HTTP status codes. */
abstract class WorkerError extends Error {
  abstract readonly statusCode: number;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = this.constructor.name;
  }
}

/** 400 — Input failed structural or semantic validation. */
export class ValidationError extends WorkerError {
  readonly statusCode = 400 as const;
}

/** 400 — JSONL transcript could not be parsed. */
export class ParseError extends WorkerError {
  readonly statusCode = 400 as const;
}

/** 500 — D1 or R2 operation failed. */
export class StorageError extends WorkerError {
  readonly statusCode = 500 as const;
}
