import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { type BunqClientConfig, createBunqClient } from "@mia-riezebos/bunq-api";
import { z } from "zod";

import { FinanceRegistry, type FinanceRegistryEntry } from "./registry.js";

const connectionSchema = z.object({
  id: z.string().min(1),
  environment: z.enum(["sandbox", "production"]),
  apiKeyFile: z.string().min(1),
  contextFile: z.string().min(1),
  deviceDescription: z.string().min(1).optional(),
  permittedIps: z.array(z.string().min(1)).optional(),
});

const manifestSchema = z
  .object({
    version: z.literal(1),
    connections: z.array(connectionSchema).min(1),
    allowedHostnames: z.array(z.string().min(1)).optional(),
    allowedOriginHostnames: z.array(z.string().min(1)).optional(),
  })
  .superRefine((manifest, context) => {
    const ids = new Set<string>();
    for (const connection of manifest.connections) {
      if (ids.has(connection.id)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate connection id: ${connection.id}`,
          path: ["connections"],
        });
      }
      ids.add(connection.id);
    }
    const contextFiles = new Set<string>();
    for (const connection of manifest.connections) {
      const contextFile = resolve(connection.contextFile);
      if (contextFiles.has(contextFile)) {
        context.addIssue({
          code: "custom",
          message: `Authentication context is shared by multiple connections: ${contextFile}`,
          path: ["connections"],
        });
      }
      contextFiles.add(contextFile);
    }
  });

export interface RuntimeConnectionConfig {
  readonly connectionId: string;
  readonly environment: BunqClientConfig["environment"];
  readonly apiKeyFile: string;
  readonly contextFile: string;
  readonly deviceDescription: string;
  readonly permittedIps?: readonly string[];
}

export interface RuntimeConfig {
  readonly bearerToken: string;
  readonly connections: readonly RuntimeConnectionConfig[];
  readonly allowedHostnames?: readonly string[];
  readonly allowedOriginHostnames?: readonly string[];
}

export interface RuntimeConfigFiles {
  readonly manifestFile: string;
  readonly bearerTokenFile: string;
}

const readSecret = async (path: string, name: string): Promise<string> => {
  const value = (await readFile(path, "utf8")).replace(/[\r\n]+$/, "");
  if (value === "" || value.includes("\n") || value.includes("\r")) {
    throw new Error(`${name} must contain exactly one non-empty line`);
  }
  return value;
};

export const loadRuntimeConfig = async (files: RuntimeConfigFiles): Promise<RuntimeConfig> => {
  const manifest = manifestSchema.parse(JSON.parse(await readFile(files.manifestFile, "utf8")));
  const bearerToken = await readSecret(files.bearerTokenFile, "The MCP bearer token file");
  const connections = manifest.connections.map(
    (connection): RuntimeConnectionConfig => ({
      connectionId: connection.id,
      environment: connection.environment,
      apiKeyFile: connection.apiKeyFile,
      contextFile: resolve(connection.contextFile),
      deviceDescription: connection.deviceDescription ?? `bunq-mcp ${connection.id}`,
      ...(connection.permittedIps === undefined ? {} : { permittedIps: connection.permittedIps }),
    }),
  );
  return {
    bearerToken,
    connections,
    ...(manifest.allowedHostnames === undefined
      ? {}
      : { allowedHostnames: manifest.allowedHostnames }),
    ...(manifest.allowedOriginHostnames === undefined
      ? {}
      : { allowedOriginHostnames: manifest.allowedOriginHostnames }),
  };
};

export const createFinanceRegistry = async (
  connections: readonly RuntimeConnectionConfig[],
): Promise<FinanceRegistry> => {
  const entries = connections.map(
    (connection): FinanceRegistryEntry => ({
      id: connection.connectionId,
      connect: async (signal) =>
        createBunqClient({
          connectionId: connection.connectionId,
          environment: connection.environment,
          apiKey: await readSecret(
            connection.apiKeyFile,
            `API key file for ${connection.connectionId}`,
          ),
          contextFile: connection.contextFile,
          deviceDescription: connection.deviceDescription,
          ...(connection.permittedIps === undefined
            ? {}
            : { permittedIps: connection.permittedIps }),
          signal,
        }),
    }),
  );
  const registry = new FinanceRegistry(entries);
  await registry.initialize();
  return registry;
};
