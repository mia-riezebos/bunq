import { timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";

import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  hostHeaderValidationResponse,
  type McpHttpHandler,
  McpServer,
  originValidationResponse,
} from "@modelcontextprotocol/server";

import { FinanceRegistry } from "./registry.js";
import { registerFinanceTools } from "./tools.js";

export interface BunqMcpServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly allowedHostnames?: readonly string[];
  readonly allowedOriginHostnames?: readonly string[];
  readonly onMcpServerCreated?: () => void;
  readonly registry?: FinanceRegistry;
  readonly bearerToken?: string;
}

const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_PORT = 3000;
const DEFAULT_ALLOWED_HOSTNAMES = ["127.0.0.1", "[::1]", "bunq-mcp", "localhost"];
const DEFAULT_ALLOWED_ORIGIN_HOSTNAMES = ["127.0.0.1", "[::1]", "localhost"];

const bearerMatches = (authorization: string | null, expected: string): boolean => {
  if (authorization === null || !authorization.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice("Bearer ".length));
  const configured = Buffer.from(expected);
  return supplied.length === configured.length && timingSafeEqual(supplied, configured);
};

export const validateMcpRequest = (
  request: Request,
  allowedHostnames: readonly string[],
  allowedOriginHostnames: readonly string[],
): Response | undefined =>
  hostHeaderValidationResponse(request, [...allowedHostnames]) ??
  originValidationResponse(request, [...allowedOriginHostnames]);

export const createBunqMcpHandler = (options: BunqMcpServerOptions = {}): McpHttpHandler => {
  const registry = options.registry ?? new FinanceRegistry([]);
  const handler = createMcpHandler(
    () => {
      options.onMcpServerCreated?.();

      const server = new McpServer(
        {
          name: "bunq-mcp",
          version: "0.1.0",
          description: "Read-only access to personal and business bunq finances.",
        },
        {
          capabilities: { tools: {} },
          instructions: "Use these tools only to read and analyse bunq financial data.",
        },
      );
      registerFinanceTools(server, registry);
      return server;
    },
    {
      legacy: "stateless",
      responseMode: "auto",
      onerror: (error) => console.error("MCP request failed", error),
    },
  );
  if (options.bearerToken === undefined) return handler;
  const bearerToken = options.bearerToken;
  return {
    close: handler.close,
    notify: handler.notify,
    bus: handler.bus,
    fetch: async (request, handlerOptions) => {
      if (!bearerMatches(request.headers.get("authorization"), bearerToken)) {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: {
            "content-type": "application/json",
            "www-authenticate": "Bearer",
          },
        });
      }
      return handler.fetch(request, handlerOptions);
    },
  };
};

export const startServer = async (options: BunqMcpServerOptions = {}): Promise<Server> => {
  const host = options.host ?? process.env.HOST ?? DEFAULT_HOST;
  const port = options.port ?? Number.parseInt(process.env.PORT ?? String(DEFAULT_PORT), 10);
  const allowedHostnames = [...(options.allowedHostnames ?? DEFAULT_ALLOWED_HOSTNAMES)];
  const allowedOriginHostnames = [
    ...(options.allowedOriginHostnames ?? DEFAULT_ALLOWED_ORIGIN_HOSTNAMES),
  ];
  const mcp = createBunqMcpHandler(options);
  const handleMcp = toNodeHandler({
    fetch: async (request, handlerOptions) => {
      const url = new URL(request.url);
      if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });

      const rejected = validateMcpRequest(request, allowedHostnames, allowedOriginHostnames);

      return rejected ?? mcp.fetch(request, handlerOptions);
    },
  });

  const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/healthz") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"status":"ok"}');
      return;
    }

    request.method ??= "GET";
    request.url ??= "/";
    void handleMcp(request as typeof request & { method: string; url: string }, response);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  console.info(`bunq-mcp listening on http://${host}:${port}/mcp`);
  return server;
};
