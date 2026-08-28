import { Effect } from "effect";

import type { BunqUser } from "../client.js";
import { BunqDecodeError } from "../errors.js";
import { optionalString, requiredNumber, responseItems } from "./envelope.js";
import { BunqConnection } from "./services.js";
import { asBunqError } from "./transport.js";

const userType = (bunqType: string): BunqUser["type"] => {
  if (bunqType === "UserPerson") return "person";
  if (bunqType === "UserCompany") return "company";
  if (bunqType === "UserApiKey") return "api-key";
  if (bunqType === "UserPaymentServiceProvider") return "payment-service-provider";
  return "unknown";
};

export const listUsers = (connectionId: string, signal?: AbortSignal) =>
  Effect.gen(function* () {
    const connection = yield* BunqConnection;
    const response = yield* Effect.tryPromise({
      try: () => connection.request("/user", "users.list", signal),
      catch: (cause) => asBunqError(cause, connectionId, "users.list"),
    });

    return responseItems(response, connectionId, "users.list").map((wrapper): BunqUser => {
      const entries = Object.entries(wrapper);
      if (entries.length !== 1) {
        throw new BunqDecodeError("bunq returned a malformed user wrapper", {
          connectionId,
          operation: "users.list",
        });
      }
      const [bunqType, raw] = entries[0] as [string, unknown];
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new BunqDecodeError("bunq returned a malformed user", {
          connectionId,
          operation: "users.list",
        });
      }
      const value = raw as Record<string, unknown>;
      const publicUuid = optionalString(value.public_uuid);
      const displayName = optionalString(value.display_name) ?? optionalString(value.name);
      const status = optionalString(value.status);
      return {
        connectionId,
        id: requiredNumber(value.id, "user id", connectionId, "users.list"),
        bunqType,
        type: userType(bunqType),
        ...(publicUuid === undefined ? {} : { publicUuid }),
        ...(displayName === undefined ? {} : { displayName }),
        ...(status === undefined ? {} : { status }),
      };
    });
  }).pipe(Effect.withSpan("bunq-api.users.list", { attributes: { connectionId } }));
