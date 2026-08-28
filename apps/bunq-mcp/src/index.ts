import { createFinanceRegistry, loadRuntimeConfig } from "./config.js";
import { startServer } from "./server.js";

const config = await loadRuntimeConfig({
  manifestFile: process.env.BUNQ_MCP_CONFIG ?? "/config/bunq.json",
  bearerTokenFile: process.env.BUNQ_MCP_TOKEN_FILE ?? "/run/secrets/bunq_mcp_token",
});
const registry = await createFinanceRegistry(config.connections);
const server = await startServer({
  registry,
  bearerToken: config.bearerToken,
  ...(config.allowedHostnames === undefined ? {} : { allowedHostnames: config.allowedHostnames }),
  ...(config.allowedOriginHostnames === undefined
    ? {}
    : { allowedOriginHostnames: config.allowedOriginHostnames }),
});

const shutdown = () => {
  void registry
    .close()
    .then(
      () =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error === undefined ? resolve() : reject(error)));
        }),
    )
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
