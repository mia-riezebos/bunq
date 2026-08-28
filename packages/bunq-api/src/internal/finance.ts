import { Effect } from "effect";

import type {
  BunqPage,
  BunqPageInput,
  LabelMonetaryAccount,
  MonetaryAccount,
  Money,
  Payment,
} from "../client.js";
import { BunqConfigurationError, BunqDecodeError } from "../errors.js";
import { optionalString, requiredNumber, responseItems } from "./envelope.js";
import { BunqConnection } from "./services.js";
import { asBunqError } from "./transport.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const money = (value: unknown, connectionId: string, operation: string, field: string): Money => {
  if (!isRecord(value)) {
    throw new BunqDecodeError(`bunq returned an invalid ${field}`, { connectionId, operation });
  }
  const amount = optionalString(value.value);
  const currency = optionalString(value.currency);
  if (amount === undefined || !/^-?\d+(?:\.\d+)?$/.test(amount) || currency === undefined) {
    throw new BunqDecodeError(`bunq returned an invalid ${field}`, { connectionId, operation });
  }
  return { value: amount, currency };
};

const label = (value: unknown): LabelMonetaryAccount | undefined => {
  if (!isRecord(value)) return undefined;
  const type = optionalString(value.type);
  const aliasValue = optionalString(value.value);
  if (type === undefined || aliasValue === undefined) return undefined;
  const name = optionalString(value.name);
  const country = optionalString(value.country);
  const publicUuid = optionalString(value.user_uuid);
  const merchantCategoryCode = optionalString(value.merchant_category_code);
  return {
    type,
    value: aliasValue,
    ...(name === undefined ? {} : { name }),
    ...(country === undefined ? {} : { country }),
    ...(publicUuid === undefined ? {} : { publicUuid }),
    ...(merchantCategoryCode === undefined ? {} : { merchantCategoryCode }),
  };
};

const instant = (
  value: unknown,
  connectionId: string,
  operation: string,
  field: string,
): { readonly raw: string; readonly iso: string } | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new BunqDecodeError(`bunq returned an invalid ${field}`, { connectionId, operation });
  }
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\.(\d{6})$/.exec(value);
  if (match === null) {
    throw new BunqDecodeError(`bunq returned an invalid ${field}`, { connectionId, operation });
  }
  return { raw: value, iso: `${match[1]}T${match[2]}.${match[3]?.slice(0, 3)}Z` };
};

export const decodePaginationCursors = (
  value: unknown,
  connectionId: string,
  operation: string,
): BunqPage<never>["cursors"] => {
  if (!isRecord(value)) return {};
  const cursor = (field: string, parameter: string): string | undefined => {
    const rawUrl = value[field];
    if (rawUrl === undefined || rawUrl === null) return undefined;
    if (typeof rawUrl !== "string" || rawUrl === "") {
      throw new BunqDecodeError(`bunq returned an invalid pagination ${field}`, {
        connectionId,
        operation,
      });
    }
    try {
      const cursorValue = new URL(rawUrl, "https://api.bunq.invalid").searchParams.get(parameter);
      if (cursorValue === null || cursorValue === "") throw new Error("missing cursor");
      return cursorValue;
    } catch (cause) {
      throw new BunqDecodeError(`bunq returned an invalid pagination ${field}`, {
        connectionId,
        operation,
        cause,
      });
    }
  };
  const older = cursor("older_url", "older_id");
  const newer = cursor("newer_url", "newer_id");
  const future = cursor("future_url", "newer_id");
  return {
    ...(older === undefined ? {} : { older }),
    ...(newer === undefined ? {} : { newer }),
    ...(future === undefined ? {} : { future }),
  };
};

const pagination = (page: BunqPageInput | undefined): string => {
  if (page === undefined) return "";
  if (page.older !== undefined && page.newer !== undefined) {
    throw new BunqConfigurationError("A page cannot use older and newer cursors together");
  }
  if (
    page.count !== undefined &&
    (!Number.isSafeInteger(page.count) || page.count < 1 || page.count > 200)
  ) {
    throw new BunqConfigurationError("Page count must be between 1 and 200");
  }
  const search = new URLSearchParams();
  if (page.count !== undefined) search.set("count", String(page.count));
  if (page.older !== undefined) search.set("older_id", page.older);
  if (page.newer !== undefined) search.set("newer_id", page.newer);
  const query = search.toString();
  return query === "" ? "" : `?${query}`;
};

const wirePage = (value: unknown, connectionId: string, operation: string) => {
  if (!isRecord(value)) {
    throw new BunqDecodeError("bunq returned a malformed response envelope", {
      connectionId,
      operation,
    });
  }
  return {
    items: responseItems(value, connectionId, operation),
    cursors: decodePaginationCursors(value.Pagination, connectionId, operation),
  };
};

export const listMonetaryAccounts = (
  connectionId: string,
  userId: number,
  page?: BunqPageInput,
  signal?: AbortSignal,
) =>
  Effect.gen(function* () {
    const connection = yield* BunqConnection;
    const operation = "monetaryAccounts.list";
    const query = yield* Effect.try({
      try: () => pagination(page),
      catch: (cause) => asBunqError(cause, connectionId, operation),
    });
    const response = yield* Effect.tryPromise({
      try: () => connection.request(`/user/${userId}/monetary-account${query}`, operation, signal),
      catch: (cause) => asBunqError(cause, connectionId, operation),
    });
    return yield* Effect.try({
      try: (): BunqPage<MonetaryAccount> => {
        const decoded = wirePage(response, connectionId, operation);
        return {
          items: decoded.items.map((wrapper) => {
            const entries = Object.entries(wrapper);
            if (entries.length !== 1 || !isRecord(entries[0]?.[1])) {
              throw new BunqDecodeError("bunq returned a malformed monetary account", {
                connectionId,
                operation,
              });
            }
            const [bunqType, raw] = entries[0] as [string, Record<string, unknown>];
            const aliases = Array.isArray(raw.alias)
              ? raw.alias
                  .map(label)
                  .filter((item): item is LabelMonetaryAccount => item !== undefined)
              : [];
            const publicUuid = optionalString(raw.uuid) ?? optionalString(raw.public_uuid);
            const description = optionalString(raw.description);
            const status = optionalString(raw.status);
            const subStatus = optionalString(raw.sub_status);
            return {
              connectionId,
              userId: requiredNumber(
                raw.user_id ?? userId,
                "account user id",
                connectionId,
                operation,
              ),
              id: requiredNumber(raw.id, "monetary account id", connectionId, operation),
              bunqType,
              balance: money(raw.balance, connectionId, operation, "account balance"),
              aliases,
              ...(publicUuid === undefined ? {} : { publicUuid }),
              ...(description === undefined ? {} : { description }),
              ...(status === undefined ? {} : { status }),
              ...(subStatus === undefined ? {} : { subStatus }),
            };
          }),
          cursors: decoded.cursors,
        };
      },
      catch: (cause) => asBunqError(cause, connectionId, operation),
    });
  }).pipe(Effect.withSpan("bunq-api.monetary-accounts.list", { attributes: { connectionId } }));

export const listPayments = (
  connectionId: string,
  userId: number,
  monetaryAccountId: number,
  page?: BunqPageInput,
  signal?: AbortSignal,
) =>
  Effect.gen(function* () {
    const connection = yield* BunqConnection;
    const operation = "payments.list";
    const query = yield* Effect.try({
      try: () => pagination(page),
      catch: (cause) => asBunqError(cause, connectionId, operation),
    });
    const response = yield* Effect.tryPromise({
      try: () =>
        connection.request(
          `/user/${userId}/monetary-account/${monetaryAccountId}/payment${query}`,
          operation,
          signal,
        ),
      catch: (cause) => asBunqError(cause, connectionId, operation),
    });
    return yield* Effect.try({
      try: (): BunqPage<Payment> => {
        const decoded = wirePage(response, connectionId, operation);
        return {
          items: decoded.items.map((wrapper) => {
            const raw = wrapper.Payment;
            if (!isRecord(raw)) {
              throw new BunqDecodeError("bunq returned a malformed payment", {
                connectionId,
                operation,
              });
            }
            const amount = money(raw.amount, connectionId, operation, "payment amount");
            const created = instant(raw.created, connectionId, operation, "payment created time");
            const updated = instant(raw.updated, connectionId, operation, "payment updated time");
            const balanceAfterMutation = isRecord(raw.balance_after_mutation)
              ? money(raw.balance_after_mutation, connectionId, operation, "post-payment balance")
              : undefined;
            const description = optionalString(raw.description);
            const type = optionalString(raw.type);
            const subType = optionalString(raw.sub_type);
            const status = optionalString(raw.status);
            const ownAccount = label(raw.alias);
            const counterparty = label(raw.counterparty_alias);
            return {
              connectionId,
              userId,
              monetaryAccountId,
              id: requiredNumber(raw.id, "payment id", connectionId, operation),
              amount,
              direction: amount.value.startsWith("-") ? "outgoing" : "incoming",
              ...(created === undefined
                ? {}
                : { rawCreatedAt: created.raw, createdAt: created.iso }),
              ...(updated === undefined
                ? {}
                : { rawUpdatedAt: updated.raw, updatedAt: updated.iso }),
              ...(balanceAfterMutation === undefined ? {} : { balanceAfterMutation }),
              ...(description === undefined ? {} : { description }),
              ...(type === undefined ? {} : { type }),
              ...(subType === undefined ? {} : { subType }),
              ...(status === undefined ? {} : { status }),
              ...(ownAccount === undefined ? {} : { ownAccount }),
              ...(counterparty === undefined ? {} : { counterparty }),
            };
          }),
          cursors: decoded.cursors,
        };
      },
      catch: (cause) => asBunqError(cause, connectionId, operation),
    });
  }).pipe(Effect.withSpan("bunq-api.payments.list", { attributes: { connectionId } }));
