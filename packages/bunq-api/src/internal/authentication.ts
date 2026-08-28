import { generateKeyPairSync } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Redacted, Schema } from "effect";

import type { BunqClientConfig } from "../client.js";
import { BunqAuthenticationError, BunqConfigurationError } from "../errors.js";
import { findResponseValue, requiredNumber, responseItems } from "./envelope.js";
import { FetchBunqTransport } from "./transport.js";

interface StoredSession {
  readonly token: string;
  readonly userId: number;
  readonly expiresAt: string;
}

interface StoredAuthenticationContext {
  readonly version: 1;
  readonly connectionId: string;
  readonly environment: BunqClientConfig["environment"];
  readonly clientPrivateKey: string;
  readonly clientPublicKey: string;
  readonly installationToken: string;
  readonly serverPublicKey: string;
  readonly deviceId: number;
  readonly session?: StoredSession;
}

const baseUrls = {
  production: "https://api.bunq.com/v1",
  sandbox: "https://public-api.sandbox.bunq.com/v1",
} as const;

const storedSessionSchema = Schema.Struct({
  token: Schema.String,
  userId: Schema.Number,
  expiresAt: Schema.String,
});

const storedAuthenticationContextSchema = Schema.Struct({
  version: Schema.Literal(1),
  connectionId: Schema.String,
  environment: Schema.Literals(["sandbox", "production"]),
  clientPrivateKey: Schema.String,
  clientPublicKey: Schema.String,
  installationToken: Schema.String,
  serverPublicKey: Schema.String,
  deviceId: Schema.Number,
  session: Schema.optional(storedSessionSchema),
});

const loadContext = async (path: string): Promise<StoredAuthenticationContext | undefined> => {
  try {
    return Schema.decodeUnknownSync(storedAuthenticationContextSchema)(
      JSON.parse(await readFile(path, "utf8")),
    ) as StoredAuthenticationContext;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new BunqConfigurationError("The authentication context could not be loaded", { cause });
  }
};

const saveContext = async (path: string, context: StoredAuthenticationContext): Promise<void> => {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporaryPath = `${path}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(context, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, path);
};

const stringField = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value === "") {
    throw new BunqConfigurationError(`bunq authentication response omitted ${name}`);
  }
  return value;
};

export class AuthenticationContext {
  readonly #apiKey: Redacted.Redacted<string>;
  readonly #contextFile: string;
  readonly #transport: FetchBunqTransport;
  #context: StoredAuthenticationContext;
  #renewal: Promise<StoredSession> | undefined;
  #renewalCooldownUntil = 0;
  #renewalCooldownError: unknown;
  #readQueue: Promise<void> = Promise.resolve();
  readonly #recentReadStarts: number[] = [];

  private constructor(
    config: BunqClientConfig,
    transport: FetchBunqTransport,
    context: StoredAuthenticationContext,
  ) {
    this.#apiKey = Redacted.make(config.apiKey);
    this.#contextFile = config.contextFile;
    this.#transport = transport;
    this.#context = context;
  }

  static async create(config: BunqClientConfig): Promise<AuthenticationContext> {
    if (config.connectionId.trim() === "" || config.apiKey === "" || config.contextFile === "") {
      throw new BunqConfigurationError("connectionId, apiKey, and contextFile are required", {
        connectionId: config.connectionId,
      });
    }
    const transport = new FetchBunqTransport({
      baseUrl: baseUrls[config.environment],
      connectionId: config.connectionId,
      fetch: config.fetch ?? globalThis.fetch,
    });
    let context = await loadContext(config.contextFile);
    if (context !== undefined) {
      if (
        context.connectionId !== config.connectionId ||
        context.environment !== config.environment
      ) {
        throw new BunqConfigurationError(
          "The authentication context belongs to another connection",
          {
            connectionId: config.connectionId,
          },
        );
      }
    } else {
      context = await AuthenticationContext.provision(config, transport);
      await saveContext(config.contextFile, context);
    }
    const authentication = new AuthenticationContext(config, transport, context);
    await authentication.ensureSession(config.signal);
    return authentication;
  }

  private static async provision(
    config: BunqClientConfig,
    transport: FetchBunqTransport,
  ): Promise<StoredAuthenticationContext> {
    const keys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const installation = responseItems(
      await transport.execute({
        method: "POST",
        path: "/installation",
        body: { client_public_key: keys.publicKey },
        operation: "provision.installation",
        ...(config.signal === undefined ? {} : { signal: config.signal }),
      }),
      config.connectionId,
      "provision.installation",
    );
    const installationToken = stringField(
      findResponseValue(installation, "Token", config.connectionId, "provision.installation").token,
      "installation token",
    );
    const serverPublicKey = stringField(
      findResponseValue(
        installation,
        "ServerPublicKey",
        config.connectionId,
        "provision.installation",
      ).server_public_key,
      "server public key",
    );
    const device = responseItems(
      await transport.execute({
        method: "POST",
        path: "/device-server",
        body: {
          description: config.deviceDescription,
          secret: config.apiKey,
          ...(config.permittedIps === undefined ? {} : { permitted_ips: config.permittedIps }),
        },
        authenticationToken: installationToken,
        clientPrivateKey: keys.privateKey,
        serverPublicKey,
        operation: "provision.device",
        ...(config.signal === undefined ? {} : { signal: config.signal }),
      }),
      config.connectionId,
      "provision.device",
    );
    const deviceId = requiredNumber(
      findResponseValue(device, "Id", config.connectionId, "provision.device").id,
      "device id",
      config.connectionId,
      "provision.device",
    );
    return {
      version: 1,
      connectionId: config.connectionId,
      environment: config.environment,
      clientPrivateKey: keys.privateKey,
      clientPublicKey: keys.publicKey,
      installationToken,
      serverPublicKey,
      deviceId,
    };
  }

  async ensureSession(signal?: AbortSignal): Promise<StoredSession> {
    const current = this.#context.session;
    if (current !== undefined && Date.parse(current.expiresAt) - Date.now() > 30_000)
      return current;
    if (this.#renewal !== undefined) return this.#renewal;
    if (Date.now() < this.#renewalCooldownUntil) throw this.#renewalCooldownError;
    this.#renewal = this.#openSession(signal);
    try {
      const session = await this.#renewal;
      this.#renewalCooldownUntil = 0;
      this.#renewalCooldownError = undefined;
      return session;
    } catch (error) {
      this.#renewalCooldownUntil = Date.now() + 30_000;
      this.#renewalCooldownError = error;
      throw error;
    } finally {
      this.#renewal = undefined;
    }
  }

  async request(
    path: string,
    operation: string,
    signal?: AbortSignal,
    allowAuthenticationRetry = true,
  ): Promise<unknown> {
    const preceding = this.#readQueue;
    let release = (): void => {};
    this.#readQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await preceding;
    let released = false;
    try {
      const now = Date.now();
      while (this.#recentReadStarts[0] !== undefined && this.#recentReadStarts[0] <= now - 3_000) {
        this.#recentReadStarts.shift();
      }
      const oldest = this.#recentReadStarts[0];
      if (this.#recentReadStarts.length >= 3 && oldest !== undefined) {
        await delay(Math.max(0, oldest + 3_000 - Date.now()), undefined, { signal });
      }
      const startedAt = Date.now();
      while (
        this.#recentReadStarts[0] !== undefined &&
        this.#recentReadStarts[0] <= startedAt - 3_000
      ) {
        this.#recentReadStarts.shift();
      }
      this.#recentReadStarts.push(startedAt);
      release();
      released = true;
      return await this.#requestNow(path, operation, signal, allowAuthenticationRetry);
    } finally {
      if (!released) release();
    }
  }

  async #requestNow(
    path: string,
    operation: string,
    signal: AbortSignal | undefined,
    allowAuthenticationRetry: boolean,
  ): Promise<unknown> {
    const session = await this.ensureSession(signal);
    try {
      return await this.#authenticatedRequest(path, operation, session.token, signal);
    } catch (error) {
      if (!(error instanceof BunqAuthenticationError) || error.status !== 401) throw error;
      if (!allowAuthenticationRetry) throw error;
      if (this.#context.session?.token === session.token) {
        const { session: _expired, ...withoutSession } = this.#context;
        this.#context = withoutSession;
        await saveContext(this.#contextFile, this.#context);
      }
      return this.request(path, operation, signal, false);
    }
  }

  close(): void {
    Redacted.wipeUnsafe(this.#apiKey);
  }

  async #openSession(signal?: AbortSignal): Promise<StoredSession> {
    const operation = "session.open";
    const response = responseItems(
      await this.#transport.execute({
        method: "POST",
        path: "/session-server",
        body: { secret: Redacted.value(this.#apiKey) },
        authenticationToken: this.#context.installationToken,
        clientPrivateKey: this.#context.clientPrivateKey,
        serverPublicKey: this.#context.serverPublicKey,
        operation,
        ...(signal === undefined ? {} : { signal }),
      }),
      this.#context.connectionId,
      operation,
    );
    const token = stringField(
      findResponseValue(response, "Token", this.#context.connectionId, operation).token,
      "session token",
    );
    const userWrapper = response.find((item) =>
      Object.keys(item).some((key) => key.startsWith("User")),
    );
    const user = userWrapper?.[Object.keys(userWrapper)[0] ?? ""];
    if (typeof user !== "object" || user === null) {
      throw new BunqConfigurationError("bunq session response omitted its user", {
        connectionId: this.#context.connectionId,
        operation,
      });
    }
    const userRecord = user as Record<string, unknown>;
    const timeout =
      typeof userRecord.session_timeout === "number" && userRecord.session_timeout > 0
        ? userRecord.session_timeout
        : 3600;
    const session = {
      token,
      userId: requiredNumber(
        userRecord.id,
        "session user id",
        this.#context.connectionId,
        operation,
      ),
      expiresAt: new Date(Date.now() + timeout * 1000).toISOString(),
    };
    this.#context = { ...this.#context, session };
    await saveContext(this.#contextFile, this.#context);
    return session;
  }

  #authenticatedRequest(
    path: string,
    operation: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.#transport.execute({
      method: "GET",
      path,
      authenticationToken: token,
      clientPrivateKey: this.#context.clientPrivateKey,
      serverPublicKey: this.#context.serverPublicKey,
      ...(signal === undefined ? {} : { signal }),
      operation,
    });
  }
}
