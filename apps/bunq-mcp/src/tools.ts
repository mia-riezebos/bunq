import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import type { FinanceRegistry } from "./registry.js";

const connectionSelection = z.object({
  connectionIds: z.array(z.string().min(1)).max(32).optional(),
});

const paymentSelection = connectionSelection.extend({
  accounts: z
    .array(
      z.object({
        connectionId: z.string().min(1),
        userId: z.number().int().nonnegative(),
        monetaryAccountId: z.number().int().nonnegative(),
        older: z.string().min(1).optional(),
        newer: z.string().min(1).optional(),
      }),
    )
    .max(16)
    .optional(),
  countPerAccount: z.number().int().min(1).max(200).default(50),
});

const result = <T extends object>(value: T) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
  structuredContent: value as Record<string, unknown>,
});

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const registerFinanceTools = (server: McpServer, registry: FinanceRegistry): void => {
  server.registerTool(
    "bunq_connections_list",
    {
      title: "List bunq connections",
      description: "List configured bunq connections and their current availability.",
      annotations: readOnlyAnnotations,
    },
    async () => result({ connections: registry.listConnections() }),
  );

  server.registerTool(
    "bunq_users_list",
    {
      title: "List bunq users",
      description: "List personal and business users across selected bunq connections.",
      inputSchema: connectionSelection,
      annotations: readOnlyAnnotations,
    },
    async ({ connectionIds }) =>
      result(await registry.listUsers(connectionIds === undefined ? {} : { connectionIds })),
  );

  server.registerTool(
    "bunq_monetary_accounts_list",
    {
      title: "List monetary accounts",
      description: "List monetary accounts and exact balances across selected connections.",
      inputSchema: connectionSelection,
      annotations: readOnlyAnnotations,
    },
    async ({ connectionIds }) =>
      result(
        await registry.listMonetaryAccounts(connectionIds === undefined ? {} : { connectionIds }),
      ),
  );

  server.registerTool(
    "bunq_payments_list",
    {
      title: "List payments",
      description:
        "List one bounded payment page per selected monetary account. Results report partial failures.",
      inputSchema: paymentSelection,
      annotations: readOnlyAnnotations,
    },
    async ({ connectionIds, accounts, countPerAccount }) => {
      if (accounts?.some((account) => account.older !== undefined && account.newer !== undefined))
        throw new Error("An account cannot use older and newer cursors together");
      const normalizedAccounts = accounts?.map((account) => ({
        connectionId: account.connectionId,
        userId: account.userId,
        monetaryAccountId: account.monetaryAccountId,
        ...(account.older === undefined ? {} : { older: account.older }),
        ...(account.newer === undefined ? {} : { newer: account.newer }),
      }));
      return result(
        await registry.listPayments({
          ...(connectionIds === undefined ? {} : { connectionIds }),
          ...(normalizedAccounts === undefined ? {} : { accounts: normalizedAccounts }),
          countPerAccount,
        }),
      );
    },
  );
};
