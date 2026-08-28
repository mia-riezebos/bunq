import { randomUUID, sign, verify } from "node:crypto";

import {
  BunqAuthenticationError,
  BunqDecodeError,
  BunqError,
  BunqProtocolError,
  BunqRateLimitError,
  BunqTransportError,
} from "../errors.js";

export interface BunqWireRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: unknown;
  readonly authenticationToken?: string;
  readonly clientPrivateKey?: string;
  readonly serverPublicKey?: string;
  readonly signal?: AbortSignal;
  readonly operation: string;
}

export interface BunqTransportOptions {
  readonly baseUrl: string;
  readonly connectionId: string;
  readonly fetch: typeof globalThis.fetch;
}

const bunqErrorMessage = (body: unknown, fallback: string): string => {
  if (typeof body !== "object" || body === null || !("Error" in body)) return fallback;
  const errors = (body as { Error?: unknown }).Error;
  if (!Array.isArray(errors)) return fallback;
  const first = errors[0];
  if (typeof first !== "object" || first === null || !("error_description" in first))
    return fallback;
  const description = (first as { error_description?: unknown }).error_description;
  return typeof description === "string" ? description : fallback;
};

export class FetchBunqTransport {
  readonly #baseUrl: string;
  readonly #connectionId: string;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: BunqTransportOptions) {
    this.#baseUrl = options.baseUrl;
    this.#connectionId = options.connectionId;
    this.#fetch = options.fetch;
  }

  async execute(request: BunqWireRequest): Promise<unknown> {
    const body = request.body === undefined ? "" : JSON.stringify(request.body);
    const headers = new Headers({
      accept: "application/json",
      "cache-control": "no-cache",
      "content-type": "application/json",
      "user-agent": "bunq-api/0.1.0",
      "x-bunq-client-request-id": randomUUID(),
      "x-bunq-geolocation": "0 0 0 0 000",
      "x-bunq-language": "en_US",
      "x-bunq-region": "nl_NL",
    });
    if (request.authenticationToken !== undefined) {
      headers.set("x-bunq-client-authentication", request.authenticationToken);
    }
    if (request.clientPrivateKey !== undefined) {
      headers.set(
        "x-bunq-client-signature",
        sign("RSA-SHA256", Buffer.from(body), request.clientPrivateKey).toString("base64"),
      );
    }

    let response: Response;
    try {
      response = await this.#fetch(
        new Request(`${this.#baseUrl}${request.path}`, {
          method: request.method,
          headers,
          ...(request.method === "POST" ? { body } : {}),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        }),
      );
    } catch (cause) {
      if (request.signal?.aborted) throw cause;
      throw new BunqTransportError("The bunq request could not be completed", {
        connectionId: this.#connectionId,
        operation: request.operation,
        cause,
      });
    }

    const responseBytes = Buffer.from(await response.arrayBuffer());
    if (response.ok && request.serverPublicKey !== undefined) {
      const signature = response.headers.get("x-bunq-server-signature");
      if (signature === null) {
        throw new BunqProtocolError("bunq omitted the response signature", {
          connectionId: this.#connectionId,
          operation: request.operation,
          status: response.status,
        });
      }
      let valid = false;
      try {
        valid = verify(
          "RSA-SHA256",
          responseBytes,
          request.serverPublicKey,
          Buffer.from(signature, "base64"),
        );
      } catch (cause) {
        throw new BunqProtocolError("bunq returned a malformed response signature", {
          connectionId: this.#connectionId,
          operation: request.operation,
          status: response.status,
          cause,
        });
      }
      if (!valid) {
        throw new BunqProtocolError("bunq response signature verification failed", {
          connectionId: this.#connectionId,
          operation: request.operation,
          status: response.status,
        });
      }
    }

    let responseBody: string;
    try {
      responseBody = new TextDecoder("utf-8", { fatal: true }).decode(responseBytes);
    } catch (cause) {
      throw new BunqDecodeError("bunq returned invalid UTF-8", {
        connectionId: this.#connectionId,
        operation: request.operation,
        status: response.status,
        cause,
      });
    }
    let decoded: unknown;
    try {
      decoded = responseBody === "" ? {} : JSON.parse(responseBody);
    } catch (cause) {
      throw new BunqDecodeError("bunq returned invalid JSON", {
        connectionId: this.#connectionId,
        operation: request.operation,
        status: response.status,
        cause,
      });
    }

    if (!response.ok) {
      const options = {
        connectionId: this.#connectionId,
        operation: request.operation,
        status: response.status,
      };
      const message = bunqErrorMessage(decoded, `bunq returned HTTP ${response.status}`);
      if (response.status === 401 || response.status === 403) {
        throw new BunqAuthenticationError(message, options);
      }
      if (response.status === 429) throw new BunqRateLimitError(message, options);
      throw new BunqTransportError(message, options);
    }

    return decoded;
  }
}

export const asBunqError = (cause: unknown, connectionId: string, operation: string): BunqError =>
  cause instanceof BunqError
    ? cause
    : new BunqTransportError("The bunq operation failed", { connectionId, operation, cause });
