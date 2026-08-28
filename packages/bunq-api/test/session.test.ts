import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createBunqClient } from "../src/index.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("bunq session renewal", () => {
  it("opens one new session when concurrent reads reject the current token", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bunq-api-session-test-"));
    temporaryDirectories.push(directory);
    const contextFile = join(directory, "context.json");
    const clientKeys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const serverKeys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    await writeFile(
      contextFile,
      JSON.stringify({
        version: 1,
        connectionId: "personal",
        environment: "sandbox",
        clientPrivateKey: clientKeys.privateKey,
        clientPublicKey: clientKeys.publicKey,
        installationToken: "installation-token",
        serverPublicKey: serverKeys.publicKey,
        deviceId: 1,
        session: {
          token: "old-session",
          userId: 42,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      }),
    );
    let sessionRequests = 0;
    const signedResponse = (value: unknown): Response => {
      const body = JSON.stringify(value);
      return new Response(body, {
        headers: {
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
      const path = new URL(request.url).pathname;
      const token = request.headers.get("x-bunq-client-authentication");
      if (path.endsWith("/session-server")) {
        sessionRequests += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return signedResponse({
          Response: [
            { Token: { id: 2, token: "new-session" } },
            { UserPerson: { id: 42, session_timeout: 3600 } },
          ],
        });
      }
      if (path.endsWith("/user") && token === "old-session") {
        return new Response(JSON.stringify({ Error: [{ error_description: "expired session" }] }), {
          status: 401,
        });
      }
      if (path.endsWith("/user") && token === "new-session") {
        return signedResponse({
          Response: [{ UserPerson: { id: 42, display_name: "Mia" } }],
        });
      }
      return new Response("not found", { status: 404 });
    };
    const client = await createBunqClient({
      connectionId: "personal",
      environment: "sandbox",
      apiKey: "secret-api-key",
      contextFile,
      deviceDescription: "bunq-api test",
      fetch: fetchMock,
    });

    const [first, second] = await Promise.all([client.listUsers(), client.listUsers()]);

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(sessionRequests).toBe(1);
    await client.close();
  });
});
