import { generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { BunqClosedError, createBunqClient } from "../src/index.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

const makeTemporaryContextFile = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "bunq-api-test-"));
  temporaryDirectories.push(directory);
  return join(directory, "context.json");
};

describe("bunq-api", () => {
  it("provisions a signed connection and lists its users through the Promise interface", async () => {
    const serverKeys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    let clientPublicKey: string | undefined;
    const requests: Request[] = [];
    const signedResponse = (value: unknown): Response => {
      const body = JSON.stringify(value);
      return new Response(body, {
        headers: {
          "content-type": "application/json",
          "x-bunq-server-signature": sign(
            "RSA-SHA256",
            Buffer.from(body),
            serverKeys.privateKey,
          ).toString("base64"),
        },
      });
    };
    const fetchMock: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request.clone());
      const path = new URL(request.url).pathname;
      const body = await request.clone().text();

      if (path.endsWith("/installation")) {
        clientPublicKey = (JSON.parse(body) as { client_public_key: string }).client_public_key;
        return new Response(
          JSON.stringify({
            Response: [
              { Id: { id: 1 } },
              { Token: { id: 1, token: "installation-token" } },
              { ServerPublicKey: { server_public_key: serverKeys.publicKey } },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        );
      }

      expect(clientPublicKey).toBeDefined();
      expect(
        verify(
          "RSA-SHA256",
          Buffer.from(body),
          clientPublicKey as string,
          Buffer.from(request.headers.get("x-bunq-client-signature") ?? "", "base64"),
        ),
      ).toBe(true);

      if (path.endsWith("/device-server")) {
        expect(request.headers.get("x-bunq-client-authentication")).toBe("installation-token");
        return signedResponse({ Response: [{ Id: { id: 2 } }] });
      }
      if (path.endsWith("/session-server")) {
        expect(request.headers.get("x-bunq-client-authentication")).toBe("installation-token");
        return signedResponse({
          Response: [
            { Token: { id: 2, token: "session-token" } },
            {
              UserPerson: {
                id: 42,
                public_uuid: "person-uuid",
                display_name: "Mia",
                status: "ACTIVE",
                session_timeout: 3600,
              },
            },
          ],
        });
      }
      if (path.endsWith("/user")) {
        expect(request.method).toBe("GET");
        expect(request.headers.get("x-bunq-client-authentication")).toBe("session-token");
        return signedResponse({
          Response: [
            {
              UserPerson: {
                id: 42,
                public_uuid: "person-uuid",
                display_name: "Mia",
                status: "ACTIVE",
              },
            },
            {
              UserCompany: {
                id: 84,
                public_uuid: "company-uuid",
                name: "Mia BV",
                status: "ACTIVE",
              },
            },
          ],
        });
      }
      if (path.endsWith("/user/42/monetary-account")) {
        return signedResponse({
          Response: [
            {
              MonetaryAccountBank: {
                id: 7,
                user_id: 42,
                uuid: "account-uuid",
                description: "Daily spending",
                status: "ACTIVE",
                sub_status: "NONE",
                balance: { value: "1234.56", currency: "EUR" },
                alias: [{ type: "IBAN", value: "NL00BUNQ0000000001", name: "Mia" }],
              },
            },
          ],
          Pagination: { older_url: "https://example.test?older_id=7" },
        });
      }
      if (path.endsWith("/user/42/monetary-account/7/payment")) {
        expect(new URL(request.url).searchParams.get("count")).toBe("50");
        expect(new URL(request.url).searchParams.get("older_id")).toBe("100");
        return signedResponse({
          Response: [
            {
              Payment: {
                id: 99,
                created: "2026-08-28 10:11:12.123456",
                updated: "2026-08-28 10:11:13.000000",
                amount: { value: "-12.34", currency: "EUR" },
                balance_after_mutation: { value: "1234.56", currency: "EUR" },
                description: "Coffee",
                type: "MASTERCARD",
                sub_type: "PAYMENT",
                status: "ACCEPTED",
                alias: {
                  type: "IBAN",
                  value: "NL00BUNQ0000000001",
                  name: "Mia",
                },
                counterparty_alias: {
                  type: "MERCHANT",
                  value: "coffee-shop",
                  name: "Coffee Shop",
                  country: "NL",
                },
              },
            },
          ],
          Pagination: {
            newer_url: "https://example.test?newer_id=99",
            older_url: "https://example.test?older_id=90",
          },
        });
      }

      return new Response("not found", { status: 404 });
    };
    const contextFile = await makeTemporaryContextFile();
    const client = await createBunqClient({
      connectionId: "personal",
      environment: "sandbox",
      apiKey: "secret-api-key",
      contextFile,
      deviceDescription: "bunq-api test",
      fetch: fetchMock,
    });

    await expect(client.listUsers()).resolves.toEqual([
      {
        connectionId: "personal",
        id: 42,
        bunqType: "UserPerson",
        type: "person",
        publicUuid: "person-uuid",
        displayName: "Mia",
        status: "ACTIVE",
      },
      {
        connectionId: "personal",
        id: 84,
        bunqType: "UserCompany",
        type: "company",
        publicUuid: "company-uuid",
        displayName: "Mia BV",
        status: "ACTIVE",
      },
    ]);
    await expect(client.listMonetaryAccounts({ userId: 42 })).resolves.toEqual({
      items: [
        {
          connectionId: "personal",
          userId: 42,
          id: 7,
          bunqType: "MonetaryAccountBank",
          publicUuid: "account-uuid",
          description: "Daily spending",
          status: "ACTIVE",
          subStatus: "NONE",
          balance: { value: "1234.56", currency: "EUR" },
          aliases: [{ type: "IBAN", value: "NL00BUNQ0000000001", name: "Mia" }],
        },
      ],
      cursors: { older: "7" },
    });
    await expect(
      client.listPayments({
        userId: 42,
        monetaryAccountId: 7,
        page: { count: 50, older: "100" },
      }),
    ).resolves.toEqual({
      items: [
        {
          connectionId: "personal",
          userId: 42,
          monetaryAccountId: 7,
          id: 99,
          rawCreatedAt: "2026-08-28 10:11:12.123456",
          createdAt: "2026-08-28T10:11:12.123Z",
          rawUpdatedAt: "2026-08-28 10:11:13.000000",
          updatedAt: "2026-08-28T10:11:13.000Z",
          amount: { value: "-12.34", currency: "EUR" },
          balanceAfterMutation: { value: "1234.56", currency: "EUR" },
          direction: "outgoing",
          description: "Coffee",
          type: "MASTERCARD",
          subType: "PAYMENT",
          status: "ACCEPTED",
          ownAccount: {
            type: "IBAN",
            value: "NL00BUNQ0000000001",
            name: "Mia",
          },
          counterparty: {
            type: "MERCHANT",
            value: "coffee-shop",
            name: "Coffee Shop",
            country: "NL",
          },
        },
      ],
      cursors: { newer: "99", older: "90" },
    });
    await client.close();

    const restored = await createBunqClient({
      connectionId: "personal",
      environment: "sandbox",
      apiKey: "secret-api-key",
      contextFile,
      deviceDescription: "bunq-api test",
      fetch: fetchMock,
    });
    await expect(restored.listUsers()).resolves.toHaveLength(2);
    await restored.close();
    await restored.close();
    await expect(restored.listUsers()).rejects.toBeInstanceOf(BunqClosedError);

    const persisted = await readFile(contextFile, "utf8");
    expect(persisted).not.toContain("secret-api-key");
    expect(JSON.parse(persisted)).toMatchObject({
      connectionId: "personal",
      environment: "sandbox",
      installationToken: "installation-token",
      serverPublicKey: serverKeys.publicKey,
    });
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/v1/installation",
      "/v1/device-server",
      "/v1/session-server",
      "/v1/user",
      "/v1/user/42/monetary-account",
      "/v1/user/42/monetary-account/7/payment",
      "/v1/user",
    ]);
  });
});
