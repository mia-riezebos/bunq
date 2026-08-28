import { describe, expect, it } from "vitest";

import { FinanceRegistry } from "../src/registry.js";
import { createBunqMcpHandler, validateMcpRequest } from "../src/server.js";

const mcpRequest = (method: string, authorization?: string, params: Record<string, unknown> = {}) =>
  new Request("http://localhost:3000/mcp", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "mcp-method": method,
      "mcp-protocol-version": "2026-07-28",
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: `${method}-1`,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": {
            name: "bunq-mcp-test",
            version: "1.0.0",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

describe("bunq-mcp", () => {
  it("creates a fresh MCP server for every modern HTTP request", async () => {
    let serverCount = 0;
    const handler = createBunqMcpHandler({
      onMcpServerCreated: () => {
        serverCount += 1;
      },
    });
    const request = () => mcpRequest("server/discover");

    const first = await handler.fetch(request());
    const second = await handler.fetch(request());

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.headers.get("mcp-session-id")).toBeNull();
    expect(second.headers.get("mcp-session-id")).toBeNull();
    expect(serverCount).toBe(2);
  });

  it("advertises only the bounded read-only finance tools", async () => {
    const handler = createBunqMcpHandler({ registry: new FinanceRegistry([]) });

    const response = await handler.fetch(mcpRequest("tools/list"));
    const message = (await response.json()) as {
      result: { tools: readonly { name: string }[] };
    };

    expect(response.status).toBe(200);
    expect(message.result.tools.map((tool) => tool.name)).toEqual([
      "bunq_connections_list",
      "bunq_users_list",
      "bunq_monetary_accounts_list",
      "bunq_payments_list",
    ]);
  });

  it("requires the configured bearer token for MCP requests", async () => {
    const handler = createBunqMcpHandler({ bearerToken: "mcp-secret" });

    const rejected = await handler.fetch(mcpRequest("server/discover"));
    const accepted = await handler.fetch(mcpRequest("server/discover", "Bearer mcp-secret"));

    expect(rejected.status).toBe(401);
    expect(rejected.headers.get("www-authenticate")).toBe("Bearer");
    expect(accepted.status).toBe(200);
  });

  it("validates Origin values against hostnames", () => {
    const local = new Request("http://localhost:3000/mcp", {
      headers: { host: "localhost:3000", origin: "http://localhost:8200" },
    });
    const remote = new Request("http://localhost:3000/mcp", {
      headers: { host: "localhost:3000", origin: "https://evil.example" },
    });

    expect(validateMcpRequest(local, ["localhost"], ["localhost"])).toBeUndefined();
    expect(validateMcpRequest(remote, ["localhost"], ["localhost"])?.status).toBe(403);
  });

  it("returns structured connection status from a tool call", async () => {
    const handler = createBunqMcpHandler({
      registry: new FinanceRegistry([{ id: "personal", error: new Error("offline") }]),
    });

    const response = await handler.fetch(
      mcpRequest("tools/call", undefined, {
        name: "bunq_connections_list",
        arguments: {},
      }),
    );
    const message = (await response.json()) as {
      result: { structuredContent: Record<string, unknown> };
    };

    expect(response.status).toBe(200);
    expect(message.result.structuredContent).toEqual({
      connections: [
        {
          id: "personal",
          status: "unavailable",
          failure: {
            connectionId: "personal",
            code: "BunqInternalError",
            message: "offline",
          },
        },
      ],
    });
  });
});
