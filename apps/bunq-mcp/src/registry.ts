import type {
  BunqClient,
  BunqPageInput,
  BunqUser,
  MonetaryAccount,
  Payment,
} from "@mia-riezebos/bunq-api";
import { BunqError } from "@mia-riezebos/bunq-api";

export interface ConnectionFailure {
  readonly connectionId: string;
  readonly code: string;
  readonly message: string;
  readonly userId?: number;
  readonly monetaryAccountId?: number;
}
export interface FinanceCompleteness {
  readonly complete: boolean;
  readonly attemptedConnections: readonly string[];
  readonly successfulConnections: readonly string[];
  readonly failures: readonly ConnectionFailure[];
}
export interface FinanceResult<T> {
  readonly items: readonly T[];
  readonly completeness: FinanceCompleteness;
}
export type FinanceRegistryEntry =
  | { readonly id: string; readonly client: BunqClient }
  | { readonly id: string; readonly connect: (signal: AbortSignal) => Promise<BunqClient> }
  | { readonly id: string; readonly error: unknown };
interface ConnectionSlot {
  readonly id: string;
  client?: BunqClient;
  connect?: (signal: AbortSignal) => Promise<BunqClient>;
  error?: unknown;
  retryAt?: number;
  connecting?: Promise<BunqClient>;
}
export interface FinanceSelection {
  readonly connectionIds?: readonly string[];
}
export interface PaymentAccountSelection {
  readonly connectionId: string;
  readonly userId: number;
  readonly monetaryAccountId: number;
  readonly older?: string;
  readonly newer?: string;
}
export interface PaymentSelection extends FinanceSelection {
  readonly accounts?: readonly PaymentAccountSelection[];
  readonly countPerAccount?: number;
}
export interface AccountPageProvenance {
  readonly connectionId: string;
  readonly userId: number;
  readonly cursors: { readonly older?: string; readonly newer?: string; readonly future?: string };
  readonly complete: boolean;
}
export interface FinanceAccountsResult extends FinanceResult<MonetaryAccount> {
  readonly pages: readonly AccountPageProvenance[];
}
export interface PaymentPageProvenance {
  readonly connectionId: string;
  readonly userId: number;
  readonly monetaryAccountId: number;
  readonly cursors: { readonly older?: string; readonly newer?: string; readonly future?: string };
  readonly historyComplete: boolean;
}
export interface FinancePaymentsResult extends FinanceResult<Payment> {
  readonly pages: readonly PaymentPageProvenance[];
  readonly accountPages: readonly AccountPageProvenance[];
  readonly accountSelection: {
    readonly discovered: number;
    readonly read: number;
    readonly truncated: boolean;
  };
}
interface ReadBatch<T> {
  readonly items: readonly T[];
  readonly failures?: readonly ConnectionFailure[];
}

const RETRY_COOLDOWN_MS = 30_000;
const MAX_PAYMENT_ACCOUNTS = 16;
const MAX_DISCOVERY_USERS = 16;
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
const PAYMENT_RATE_BUDGET_MS = 36_000;
const failure = (
  connectionId: string,
  cause: unknown,
  scope: { readonly userId?: number; readonly monetaryAccountId?: number } = {},
): ConnectionFailure => ({
  connectionId,
  code: cause instanceof BunqError ? cause._tag : "BunqInternalError",
  message: cause instanceof Error ? cause.message : "The connection failed",
  ...scope,
});

export class FinanceRegistry {
  readonly #slots: readonly ConnectionSlot[];
  readonly #connectionTimeoutMs: number;

  constructor(
    entries: readonly FinanceRegistryEntry[],
    options: { readonly connectionTimeoutMs?: number } = {},
  ) {
    this.#slots = entries.map((entry) => ({ ...entry }));
    this.#connectionTimeoutMs = options.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS;
  }

  async initialize(): Promise<void> {
    await Promise.all(
      this.#slots.map((slot) =>
        this.#clientWithinTimeout(slot).then(
          () => {},
          () => {},
        ),
      ),
    );
  }

  listConnections(): readonly {
    readonly id: string;
    readonly status: "ready" | "unavailable";
    readonly failure?: ConnectionFailure;
  }[] {
    return this.#slots.map((slot) =>
      slot.client !== undefined
        ? { id: slot.id, status: "ready" as const }
        : {
            id: slot.id,
            status: "unavailable" as const,
            failure: failure(slot.id, slot.error ?? new Error("Connection is not initialized")),
          },
    );
  }

  async listUsers(selection: FinanceSelection = {}): Promise<FinanceResult<BunqUser>> {
    return this.#collect(selection, async (client, signal) => ({
      items: await client.listUsers({ signal }),
    }));
  }

  async listMonetaryAccounts(selection: FinanceSelection = {}): Promise<FinanceAccountsResult> {
    const pages: AccountPageProvenance[] = [];
    const collected = await this.#collect(selection, async (client, signal) => {
      const users = await client.listUsers({ signal });
      const settledPages = await Promise.allSettled(
        users.map(async (user) => ({
          user,
          page: await client.listMonetaryAccounts(
            { userId: user.id, page: { count: 200 } },
            { signal },
          ),
        })),
      );
      const accountPages = settledPages.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const failures = settledPages.flatMap((result, index) =>
        result.status === "rejected"
          ? [
              failure(client.connectionId, result.reason, {
                ...(users[index] === undefined ? {} : { userId: users[index].id }),
              }),
            ]
          : [],
      );
      for (const { user, page } of accountPages)
        pages.push({
          connectionId: client.connectionId,
          userId: user.id,
          cursors: page.cursors,
          complete: page.cursors.older === undefined,
        });
      return { items: accountPages.flatMap(({ page }) => page.items), failures };
    });
    return {
      ...collected,
      completeness: {
        ...collected.completeness,
        complete: collected.completeness.complete && pages.every((page) => page.complete),
      },
      pages,
    };
  }

  async listPayments(selection: PaymentSelection = {}): Promise<FinancePaymentsResult> {
    const selectedByAccount = selection.accounts?.map((account) => account.connectionId);
    const effectiveSelection: FinanceSelection =
      selection.connectionIds !== undefined
        ? { connectionIds: selection.connectionIds }
        : selectedByAccount === undefined
          ? {}
          : { connectionIds: [...new Set(selectedByAccount)] };
    const pages: PaymentPageProvenance[] = [];
    const accountPages: AccountPageProvenance[] = [];
    let discovered = selection.accounts?.length ?? 0;
    let read = 0;
    let truncated = false;
    let remainingAccounts = MAX_PAYMENT_ACCOUNTS;
    const selectedConnectionIds = new Set(selection.connectionIds);
    const selectionFailures =
      selection.connectionIds === undefined
        ? []
        : (selection.accounts ?? [])
            .filter((account) => !selectedConnectionIds.has(account.connectionId))
            .map((account) => ({
              connectionId: account.connectionId,
              code: "BunqConfigurationError",
              message: `Account selection conflicts with connection filter: ${account.connectionId}`,
              userId: account.userId,
              monetaryAccountId: account.monetaryAccountId,
            }));
    const collected = await this.#collect(
      effectiveSelection,
      async (client, signal) => {
        let accounts: readonly PaymentAccountSelection[];
        let discoveryFailures: readonly ConnectionFailure[] = [];
        if (selection.accounts !== undefined) {
          accounts = selection.accounts.filter(
            (account) => account.connectionId === client.connectionId,
          );
        } else {
          const allUsers = await client.listUsers({ signal });
          if (allUsers.length > MAX_DISCOVERY_USERS) truncated = true;
          const users = allUsers.slice(0, MAX_DISCOVERY_USERS);
          const settledPages = await Promise.allSettled(
            users.map(async (user) => ({
              user,
              page: await client.listMonetaryAccounts(
                { userId: user.id, page: { count: 200 } },
                { signal },
              ),
            })),
          );
          const discoveredPages = settledPages.flatMap((result) =>
            result.status === "fulfilled" ? [result.value] : [],
          );
          discoveryFailures = settledPages.flatMap((result, index) =>
            result.status === "rejected"
              ? [
                  failure(client.connectionId, result.reason, {
                    ...(users[index] === undefined ? {} : { userId: users[index].id }),
                  }),
                ]
              : [],
          );
          for (const { user, page } of discoveredPages)
            accountPages.push({
              connectionId: client.connectionId,
              userId: user.id,
              cursors: page.cursors,
              complete: page.cursors.older === undefined,
            });
          accounts = discoveredPages.flatMap(({ page }) =>
            page.items.map((account) => ({
              connectionId: client.connectionId,
              userId: account.userId,
              monetaryAccountId: account.id,
            })),
          );
          discovered += accounts.length;
        }
        if (accounts.length > remainingAccounts) {
          truncated = true;
          accounts = accounts.slice(0, remainingAccounts);
        }
        remainingAccounts -= accounts.length;
        read += accounts.length;
        const settled = await Promise.allSettled(
          accounts.map(async (account) => {
            const pageInput: BunqPageInput = {
              count: selection.countPerAccount ?? 50,
              ...(account.older === undefined ? {} : { older: account.older }),
              ...(account.newer === undefined ? {} : { newer: account.newer }),
            };
            return {
              account,
              page: await client.listPayments(
                {
                  userId: account.userId,
                  monetaryAccountId: account.monetaryAccountId,
                  page: pageInput,
                },
                { signal },
              ),
            };
          }),
        );
        const items: Payment[] = [];
        const failures: ConnectionFailure[] = [];
        for (let index = 0; index < settled.length; index += 1) {
          const result = settled[index];
          const account = accounts[index];
          if (result === undefined || account === undefined) continue;
          if (result.status === "rejected") {
            failures.push(
              failure(client.connectionId, result.reason, {
                userId: account.userId,
                monetaryAccountId: account.monetaryAccountId,
              }),
            );
            continue;
          }
          items.push(...result.value.page.items);
          pages.push({
            connectionId: client.connectionId,
            userId: account.userId,
            monetaryAccountId: account.monetaryAccountId,
            cursors: result.value.page.cursors,
            historyComplete: result.value.page.cursors.older === undefined,
          });
        }
        return { items, failures: [...discoveryFailures, ...failures] };
      },
      this.#connectionTimeoutMs + PAYMENT_RATE_BUDGET_MS,
    );
    const pageTruncation =
      accountPages.some((page) => !page.complete) || pages.some((page) => !page.historyComplete);
    const completeness = {
      ...collected.completeness,
      complete:
        collected.completeness.complete &&
        selectionFailures.length === 0 &&
        !truncated &&
        !pageTruncation,
      failures: [...collected.completeness.failures, ...selectionFailures],
    };
    return {
      ...collected,
      completeness,
      pages,
      accountPages,
      accountSelection: { discovered, read, truncated },
    };
  }

  async close(): Promise<void> {
    await Promise.all(this.#slots.map((slot) => slot.client?.close() ?? Promise.resolve()));
  }

  async #client(slot: ConnectionSlot, signal: AbortSignal): Promise<BunqClient> {
    if (slot.client !== undefined) return slot.client;
    if (slot.connect === undefined) throw slot.error ?? new Error("Connection is unavailable");
    if (slot.connecting !== undefined) return slot.connecting;
    if (slot.retryAt !== undefined && Date.now() < slot.retryAt) throw slot.error;
    const connecting = slot.connect(signal);
    slot.connecting = connecting;
    try {
      const client = await connecting;
      if (slot.connecting !== connecting) {
        await client.close();
        return client;
      }
      slot.client = client;
      delete slot.error;
      delete slot.retryAt;
      return client;
    } catch (error) {
      if (slot.connecting === connecting) {
        slot.error = error;
        slot.retryAt = Date.now() + RETRY_COOLDOWN_MS;
      }
      throw error;
    } finally {
      if (slot.connecting === connecting) delete slot.connecting;
    }
  }

  async #clientWithinTimeout(slot: ConnectionSlot): Promise<BunqClient> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const timeoutError = new Error(
      `Connection initialization exceeded ${this.#connectionTimeoutMs} ms`,
    );
    try {
      return await Promise.race([
        this.#client(slot, controller.signal),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            controller.abort(timeoutError);
            reject(timeoutError);
          }, this.#connectionTimeoutMs);
        }),
      ]);
    } catch (error) {
      if (slot.client === undefined && error === timeoutError) {
        delete slot.connecting;
        slot.error = error;
        slot.retryAt = Date.now() + RETRY_COOLDOWN_MS;
      }
      throw error;
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

  #selection(selection: FinanceSelection): {
    selected: readonly ConnectionSlot[];
    attempted: readonly string[];
    unknownFailures: readonly ConnectionFailure[];
  } {
    if (selection.connectionIds === undefined)
      return {
        selected: this.#slots,
        attempted: this.#slots.map((slot) => slot.id),
        unknownFailures: [],
      };
    const attempted = [...new Set(selection.connectionIds)];
    const byId = new Map(this.#slots.map((slot) => [slot.id, slot]));
    return {
      selected: attempted.flatMap((id) => {
        const slot = byId.get(id);
        return slot === undefined ? [] : [slot];
      }),
      attempted,
      unknownFailures: attempted.flatMap((id) =>
        byId.has(id)
          ? []
          : [
              {
                connectionId: id,
                code: "BunqConfigurationError",
                message: `Unknown connection: ${id}`,
              },
            ],
      ),
    };
  }

  async #collect<T>(
    selection: FinanceSelection,
    readOperation: (client: BunqClient, signal: AbortSignal) => Promise<ReadBatch<T>>,
    readTimeoutMs = this.#connectionTimeoutMs,
  ): Promise<FinanceResult<T>> {
    const { selected, attempted, unknownFailures } = this.#selection(selection);
    const results = await Promise.all(
      selected.map(async (slot) => {
        try {
          const client = await this.#clientWithinTimeout(slot);
          const controller = new AbortController();
          const timeoutError = new Error(`Connection read exceeded ${readTimeoutMs} ms`);
          const timeout = setTimeout(() => controller.abort(timeoutError), readTimeoutMs);
          try {
            const batch = await Promise.race([
              readOperation(client, controller.signal),
              new Promise<never>((_resolve, reject) => {
                controller.signal.addEventListener("abort", () => reject(timeoutError), {
                  once: true,
                });
              }),
            ]);
            return { slot, batch } as const;
          } finally {
            clearTimeout(timeout);
          }
        } catch (error) {
          return { slot, error } as const;
        }
      }),
    );
    const failedConnections = results
      .filter(
        (result): result is Extract<(typeof results)[number], { error: unknown }> =>
          "error" in result,
      )
      .map((result) => failure(result.slot.id, result.error));
    const successful = results.filter(
      (result): result is Extract<(typeof results)[number], { batch: ReadBatch<T> }> =>
        "batch" in result,
    );
    const failures = [
      ...unknownFailures,
      ...failedConnections,
      ...successful.flatMap((result) => result.batch.failures ?? []),
    ];
    return {
      items: successful.flatMap((result) => result.batch.items),
      completeness: {
        complete: failures.length === 0,
        attemptedConnections: attempted,
        successfulConnections: successful.map((result) => result.slot.id),
        failures,
      },
    };
  }
}
