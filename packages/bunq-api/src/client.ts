import { Cause, type Effect, Exit, Layer, ManagedRuntime } from "effect";

import { BunqAbortError, BunqClosedError, BunqError, BunqInternalError } from "./errors.js";
import { AuthenticationContext } from "./internal/authentication.js";
import { listMonetaryAccounts, listPayments } from "./internal/finance.js";
import { BunqConnection } from "./internal/services.js";
import { listUsers } from "./internal/users.js";

export type BunqEnvironment = "production" | "sandbox";

export interface BunqCallOptions {
  readonly signal?: AbortSignal;
}

export interface BunqClientConfig {
  readonly connectionId: string;
  readonly environment: BunqEnvironment;
  readonly apiKey: string;
  readonly contextFile: string;
  readonly deviceDescription: string;
  readonly permittedIps?: readonly string[];
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
}

export type BunqUserType =
  | "person"
  | "company"
  | "api-key"
  | "payment-service-provider"
  | "unknown";

export interface BunqUser {
  readonly connectionId: string;
  readonly id: number;
  readonly bunqType: string;
  readonly type: BunqUserType;
  readonly publicUuid?: string;
  readonly displayName?: string;
  readonly status?: string;
}

export interface Money {
  readonly value: string;
  readonly currency: string;
}

export interface LabelMonetaryAccount {
  readonly type: string;
  readonly value: string;
  readonly name?: string;
  readonly country?: string;
  readonly publicUuid?: string;
  readonly merchantCategoryCode?: string;
}

export interface BunqPageInput {
  readonly count?: number;
  readonly older?: string;
  readonly newer?: string;
}

export interface BunqPage<T> {
  readonly items: readonly T[];
  readonly cursors: {
    readonly older?: string;
    readonly newer?: string;
    readonly future?: string;
  };
}

export interface MonetaryAccount {
  readonly connectionId: string;
  readonly userId: number;
  readonly id: number;
  readonly bunqType: string;
  readonly publicUuid?: string;
  readonly description?: string;
  readonly status?: string;
  readonly subStatus?: string;
  readonly balance: Money;
  readonly aliases: readonly LabelMonetaryAccount[];
}

export interface Payment {
  readonly connectionId: string;
  readonly userId: number;
  readonly monetaryAccountId: number;
  readonly id: number;
  readonly rawCreatedAt?: string;
  readonly createdAt?: string;
  readonly rawUpdatedAt?: string;
  readonly updatedAt?: string;
  readonly amount: Money;
  readonly balanceAfterMutation?: Money;
  readonly direction: "incoming" | "outgoing";
  readonly description?: string;
  readonly type?: string;
  readonly subType?: string;
  readonly status?: string;
  readonly ownAccount?: LabelMonetaryAccount;
  readonly counterparty?: LabelMonetaryAccount;
}

export interface ListMonetaryAccountsInput {
  readonly userId: number;
  readonly page?: BunqPageInput;
}

export interface ListPaymentsInput {
  readonly userId: number;
  readonly monetaryAccountId: number;
  readonly page?: BunqPageInput;
}

export interface BunqClient {
  readonly connectionId: string;
  readonly listUsers: (options?: BunqCallOptions) => Promise<readonly BunqUser[]>;
  readonly listMonetaryAccounts: (
    input: ListMonetaryAccountsInput,
    options?: BunqCallOptions,
  ) => Promise<BunqPage<MonetaryAccount>>;
  readonly listPayments: (
    input: ListPaymentsInput,
    options?: BunqCallOptions,
  ) => Promise<BunqPage<Payment>>;
  readonly close: () => Promise<void>;
}

export const createBunqClient = async (config: BunqClientConfig): Promise<BunqClient> => {
  const authentication = await AuthenticationContext.create(config);
  const runtime = ManagedRuntime.make(Layer.succeed(BunqConnection, authentication));
  await runtime.context();
  let closed = false;

  const run = async <A>(
    effect: Effect.Effect<A, BunqError, BunqConnection>,
    options?: BunqCallOptions,
  ): Promise<A> => {
    if (closed) {
      throw new BunqClosedError("The bunq client is closed", {
        connectionId: config.connectionId,
      });
    }
    const exit = await runtime.runPromiseExit(effect, { signal: options?.signal });
    if (Exit.isSuccess(exit)) return exit.value;
    if (options?.signal?.aborted && Cause.hasInterrupts(exit.cause)) {
      throw new BunqAbortError(undefined, { connectionId: config.connectionId });
    }
    const cause = Cause.squash(exit.cause);
    if (cause instanceof BunqError) throw cause;
    throw new BunqInternalError("An internal bunq error occurred", {
      connectionId: config.connectionId,
      cause,
    });
  };

  return {
    connectionId: config.connectionId,
    listUsers: (options) => run(listUsers(config.connectionId, options?.signal), options),
    listMonetaryAccounts: (input, options) =>
      run(
        listMonetaryAccounts(config.connectionId, input.userId, input.page, options?.signal),
        options,
      ),
    listPayments: (input, options) =>
      run(
        listPayments(
          config.connectionId,
          input.userId,
          input.monetaryAccountId,
          input.page,
          options?.signal,
        ),
        options,
      ),
    close: async () => {
      if (closed) return;
      closed = true;
      authentication.close();
      await runtime.dispose();
    },
  };
};
