import type { BunqClient } from "@mia-riezebos/bunq-api";
import { BunqAuthenticationError } from "@mia-riezebos/bunq-api";
import { describe, expect, it } from "vitest";

import { FinanceRegistry } from "../src/registry.js";

const makeClient = (connectionId: string, fail = false): BunqClient => ({
  connectionId,
  listUsers: async () => {
    if (fail) {
      throw new BunqAuthenticationError("connection unavailable", { connectionId });
    }
    return [
      {
        connectionId,
        id: 1,
        bunqType: "UserPerson",
        type: "person",
        displayName: "Mia",
      },
    ];
  },
  listMonetaryAccounts: async ({ userId }) => ({
    items: [
      {
        connectionId,
        userId,
        id: 10,
        bunqType: "MonetaryAccountBank",
        balance: { value: "100.00", currency: "EUR" },
        aliases: [],
      },
    ],
    cursors: {},
  }),
  listPayments: async ({ userId, monetaryAccountId }) => ({
    items: [
      {
        connectionId,
        userId,
        monetaryAccountId,
        id: 100,
        amount: { value: "-5.00", currency: "EUR" },
        direction: "outgoing",
      },
    ],
    cursors: {},
  }),
  close: async () => {},
});

describe("FinanceRegistry", () => {
  it("returns a partial finance view when one connection fails", async () => {
    const registry = new FinanceRegistry([
      { id: "personal", client: makeClient("personal") },
      { id: "business", client: makeClient("business", true) },
    ]);

    await expect(registry.listUsers()).resolves.toEqual({
      items: [
        {
          connectionId: "personal",
          id: 1,
          bunqType: "UserPerson",
          type: "person",
          displayName: "Mia",
        },
      ],
      completeness: {
        complete: false,
        attemptedConnections: ["personal", "business"],
        successfulConnections: ["personal"],
        failures: [
          {
            connectionId: "business",
            code: "BunqAuthenticationError",
            message: "connection unavailable",
          },
        ],
      },
    });
  });

  it("keeps payment cursors scoped to their monetary account", async () => {
    const client = makeClient("personal");
    const registry = new FinanceRegistry([{ id: "personal", client }]);

    const result = await registry.listPayments({
      accounts: [
        {
          connectionId: "personal",
          userId: 1,
          monetaryAccountId: 10,
          older: "120",
        },
      ],
      countPerAccount: 25,
    });

    expect(result.items).toHaveLength(1);
    expect(result.pages).toEqual([
      {
        connectionId: "personal",
        userId: 1,
        monetaryAccountId: 10,
        cursors: {},
        historyComplete: true,
      },
    ]);
    expect(result.accountSelection).toEqual({ discovered: 1, read: 1, truncated: false });
  });

  it("reports unknown requested connections as incomplete", async () => {
    const registry = new FinanceRegistry([{ id: "personal", client: makeClient("personal") }]);

    const result = await registry.listUsers({ connectionIds: ["personal", "missing"] });

    expect(result.items).toHaveLength(1);
    expect(result.completeness).toMatchObject({
      complete: false,
      attemptedConnections: ["personal", "missing"],
      successfulConnections: ["personal"],
      failures: [{ connectionId: "missing", code: "BunqConfigurationError" }],
    });
  });

  it("can recover a connection after an unavailable startup", async () => {
    let attempts = 0;
    const registry = new FinanceRegistry([
      {
        id: "personal",
        connect: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error("secret is not mounted yet");
          return makeClient("personal");
        },
      },
    ]);

    await registry.initialize();
    expect(registry.listConnections()[0]?.status).toBe("unavailable");
    // Move the wall clock beyond the bounded retry cooldown.
    const originalNow = Date.now;
    Date.now = () => originalNow() + 31_000;
    try {
      await expect(registry.listUsers()).resolves.toMatchObject({
        items: [{ connectionId: "personal" }],
        completeness: { complete: true },
      });
    } finally {
      Date.now = originalNow;
    }
  });

  it("does not let one stalled connection block startup", async () => {
    let attempts = 0;
    const registry = new FinanceRegistry(
      [
        { id: "personal", client: makeClient("personal") },
        {
          id: "business",
          connect: () => {
            attempts += 1;
            return attempts === 1
              ? new Promise<BunqClient>(() => {})
              : Promise.resolve(makeClient("business"));
          },
        },
      ],
      { connectionTimeoutMs: 5 },
    );

    await registry.initialize();

    expect(registry.listConnections()).toMatchObject([
      { id: "personal", status: "ready" },
      {
        id: "business",
        status: "unavailable",
        failure: { message: "Connection initialization exceeded 5 ms" },
      },
    ]);
    const originalNow = Date.now;
    Date.now = () => originalNow() + 31_000;
    try {
      await expect(registry.listUsers({ connectionIds: ["business"] })).resolves.toMatchObject({
        items: [{ connectionId: "business" }],
        completeness: { complete: true },
      });
    } finally {
      Date.now = originalNow;
    }
  });

  it("returns healthy connections when another read stalls", async () => {
    const stalled: BunqClient = {
      ...makeClient("personal"),
      listUsers: () => new Promise(() => {}),
    };
    const registry = new FinanceRegistry(
      [
        { id: "personal", client: stalled },
        { id: "business", client: makeClient("business") },
      ],
      { connectionTimeoutMs: 5 },
    );

    const result = await registry.listUsers();

    expect(result.items).toMatchObject([{ connectionId: "business" }]);
    expect(result.completeness).toMatchObject({
      complete: false,
      successfulConnections: ["business"],
      failures: [{ connectionId: "personal", message: "Connection read exceeded 5 ms" }],
    });
  });

  it("keeps successful payment pages when another account fails", async () => {
    const base = makeClient("personal");
    const client: BunqClient = {
      ...base,
      listPayments: async ({ userId, monetaryAccountId }) => {
        if (monetaryAccountId === 11) throw new Error("rate limited");
        return base.listPayments({ userId, monetaryAccountId });
      },
    };
    const registry = new FinanceRegistry([{ id: "personal", client }]);

    const result = await registry.listPayments({
      accounts: [
        { connectionId: "personal", userId: 1, monetaryAccountId: 10 },
        { connectionId: "personal", userId: 1, monetaryAccountId: 11 },
      ],
    });

    expect(result.items).toHaveLength(1);
    expect(result.pages).toHaveLength(1);
    expect(result.completeness).toMatchObject({
      complete: false,
      successfulConnections: ["personal"],
      failures: [{ connectionId: "personal", userId: 1, monetaryAccountId: 11 }],
    });
  });

  it("does not claim complete account coverage when a newer page exists", async () => {
    const base = makeClient("personal");
    const registry = new FinanceRegistry([
      {
        id: "personal",
        client: {
          ...base,
          listMonetaryAccounts: async ({ userId }) => ({
            ...(await base.listMonetaryAccounts({ userId })),
            cursors: { older: "9" },
          }),
        },
      },
    ]);

    const result = await registry.listMonetaryAccounts();
    expect(result.completeness.complete).toBe(false);
    expect(result.pages).toEqual([
      { connectionId: "personal", userId: 1, cursors: { older: "9" }, complete: false },
    ]);
  });

  it("reports accounts that conflict with the connection filter", async () => {
    const registry = new FinanceRegistry([
      { id: "personal", client: makeClient("personal") },
      { id: "business", client: makeClient("business") },
    ]);

    const result = await registry.listPayments({
      connectionIds: ["personal"],
      accounts: [{ connectionId: "business", userId: 1, monetaryAccountId: 10 }],
    });

    expect(result.items).toHaveLength(0);
    expect(result.completeness).toMatchObject({
      complete: false,
      failures: [{ connectionId: "business", userId: 1, monetaryAccountId: 10 }],
    });
  });

  it("caps automatically discovered payment accounts across all connections", async () => {
    let paymentReads = 0;
    const clientWithAccounts = (connectionId: string): BunqClient => ({
      ...makeClient(connectionId),
      listMonetaryAccounts: async ({ userId }) => ({
        items: Array.from({ length: 10 }, (_, index) => ({
          connectionId,
          userId,
          id: index + 1,
          bunqType: "MonetaryAccountBank",
          balance: { value: "100.00", currency: "EUR" },
          aliases: [],
        })),
        cursors: {},
      }),
      listPayments: async () => {
        paymentReads += 1;
        return { items: [], cursors: {} };
      },
    });
    const registry = new FinanceRegistry([
      { id: "personal", client: clientWithAccounts("personal") },
      { id: "business", client: clientWithAccounts("business") },
    ]);

    const result = await registry.listPayments();

    expect(paymentReads).toBe(16);
    expect(result.accountSelection).toEqual({ discovered: 20, read: 16, truncated: true });
    expect(result.completeness.complete).toBe(false);
  });

  it("keeps accounts and payments when discovery fails for one user", async () => {
    const base = makeClient("personal");
    const client: BunqClient = {
      ...base,
      listUsers: async () => [
        { connectionId: "personal", id: 1, bunqType: "UserPerson", type: "person" },
        { connectionId: "personal", id: 2, bunqType: "UserCompany", type: "company" },
      ],
      listMonetaryAccounts: async ({ userId }) => {
        if (userId === 2) throw new Error("user unavailable");
        return base.listMonetaryAccounts({ userId });
      },
    };
    const registry = new FinanceRegistry([{ id: "personal", client }]);

    const accounts = await registry.listMonetaryAccounts();
    const payments = await registry.listPayments();

    expect(accounts.items).toHaveLength(1);
    expect(accounts.completeness).toMatchObject({
      complete: false,
      failures: [{ connectionId: "personal", userId: 2 }],
    });
    expect(payments.items).toHaveLength(1);
    expect(payments.completeness).toMatchObject({
      complete: false,
      failures: [{ connectionId: "personal", userId: 2 }],
    });
  });
});
