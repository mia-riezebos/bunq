import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { loadRuntimeConfig } from "../src/config.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("loadRuntimeConfig", () => {
  it("loads named connection definitions without requiring every API key at startup", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bunq-mcp-config-test-"));
    temporaryDirectories.push(directory);
    const secretsDirectory = join(directory, "secrets");
    await mkdir(secretsDirectory);
    const personalKeyFile = join(secretsDirectory, "personal-missing");
    const businessKeyFile = join(secretsDirectory, "business-missing");
    const bearerTokenFile = join(secretsDirectory, "mcp-token");
    const manifestFile = join(directory, "bunq.json");
    await Promise.all([
      writeFile(bearerTokenFile, "mcp-secret\n"),
      writeFile(
        manifestFile,
        JSON.stringify({
          version: 1,
          connections: [
            {
              id: "personal",
              environment: "production",
              apiKeyFile: personalKeyFile,
              contextFile: join(directory, "personal-context.json"),
            },
            {
              id: "business",
              environment: "sandbox",
              apiKeyFile: businessKeyFile,
              contextFile: join(directory, "business-context.json"),
              deviceDescription: "home finance",
            },
          ],
        }),
      ),
    ]);

    await expect(loadRuntimeConfig({ manifestFile, bearerTokenFile })).resolves.toEqual({
      bearerToken: "mcp-secret",
      connections: [
        {
          connectionId: "personal",
          environment: "production",
          apiKeyFile: personalKeyFile,
          contextFile: join(directory, "personal-context.json"),
          deviceDescription: "bunq-mcp personal",
        },
        {
          connectionId: "business",
          environment: "sandbox",
          apiKeyFile: businessKeyFile,
          contextFile: join(directory, "business-context.json"),
          deviceDescription: "home finance",
        },
      ],
    });
  });

  it("rejects connections that share an authentication context", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bunq-mcp-config-test-"));
    temporaryDirectories.push(directory);
    const bearerTokenFile = join(directory, "mcp-token");
    const manifestFile = join(directory, "bunq.json");
    const contextFile = join(directory, "shared.json");
    await Promise.all([
      writeFile(bearerTokenFile, "mcp-secret\n"),
      writeFile(
        manifestFile,
        JSON.stringify({
          version: 1,
          connections: [
            { id: "personal", environment: "sandbox", apiKeyFile: "one", contextFile },
            { id: "business", environment: "sandbox", apiKeyFile: "two", contextFile },
          ],
        }),
      ),
    ]);
    await expect(loadRuntimeConfig({ manifestFile, bearerTokenFile })).rejects.toThrow(
      "Authentication context is shared",
    );
  });
});
