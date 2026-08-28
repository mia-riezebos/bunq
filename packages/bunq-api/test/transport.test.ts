import { generateKeyPairSync, sign } from "node:crypto";

import { describe, expect, it } from "vitest";

import { BunqProtocolError } from "../src/errors.js";
import { FetchBunqTransport } from "../src/internal/transport.js";

describe("FetchBunqTransport", () => {
  it("verifies the bunq response signature before decoding financial data", async () => {
    const keys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const body = "{not-json";
    const transport = new FetchBunqTransport({
      baseUrl: "https://public-api.sandbox.bunq.com/v1",
      connectionId: "personal",
      fetch: async () =>
        new Response(body, {
          headers: {
            "x-bunq-server-signature": sign(
              "RSA-SHA256",
              Buffer.from(`${body}tampered`),
              keys.privateKey,
            ).toString("base64"),
          },
        }),
    });

    await expect(
      transport.execute({
        method: "GET",
        path: "/user",
        serverPublicKey: keys.publicKey,
        operation: "users.list",
      }),
    ).rejects.toBeInstanceOf(BunqProtocolError);
  });

  it("verifies the unchanged response bytes before UTF-8 decoding", async () => {
    const keys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(JSON.stringify({ Response: [] })),
    ]);
    const transport = new FetchBunqTransport({
      baseUrl: "https://public-api.sandbox.bunq.com/v1",
      connectionId: "personal",
      fetch: async () =>
        new Response(bytes, {
          headers: {
            "x-bunq-server-signature": sign("RSA-SHA256", bytes, keys.privateKey).toString(
              "base64",
            ),
          },
        }),
    });

    await expect(
      transport.execute({
        method: "GET",
        path: "/user",
        serverPublicKey: keys.publicKey,
        operation: "users.list",
      }),
    ).resolves.toEqual({ Response: [] });
  });
});
