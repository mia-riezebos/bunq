export interface BunqErrorOptions {
  readonly connectionId?: string;
  readonly operation?: string;
  readonly status?: number;
  readonly cause?: unknown;
}

export class BunqError extends Error {
  readonly _tag: string = "BunqError";
  readonly connectionId: string | undefined;
  readonly operation: string | undefined;
  readonly status: number | undefined;

  constructor(message: string, options: BunqErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = this.constructor.name;
    this.connectionId = options.connectionId;
    this.operation = options.operation;
    this.status = options.status;
  }
}

export class BunqConfigurationError extends BunqError {
  override readonly _tag = "BunqConfigurationError";
}

export class BunqAuthenticationError extends BunqError {
  override readonly _tag = "BunqAuthenticationError";
}

export class BunqRateLimitError extends BunqError {
  override readonly _tag = "BunqRateLimitError";
}

export class BunqTransportError extends BunqError {
  override readonly _tag = "BunqTransportError";
}

export class BunqProtocolError extends BunqError {
  override readonly _tag = "BunqProtocolError";
}

export class BunqDecodeError extends BunqError {
  override readonly _tag = "BunqDecodeError";
}

export class BunqClosedError extends BunqError {
  override readonly _tag = "BunqClosedError";
}

export class BunqAbortError extends BunqError {
  override readonly _tag = "BunqAbortError";

  constructor(message = "The bunq operation was aborted", options: BunqErrorOptions = {}) {
    super(message, options);
    this.name = "AbortError";
  }
}

export class BunqInternalError extends BunqError {
  override readonly _tag = "BunqInternalError";
}
