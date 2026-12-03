// MCP bridge: connect to MCP servers, expose their tools as pi-durable tools.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "../../config.ts";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { bus } from "../../runtime/events.ts";

type McpServerSpec = {
  id: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
};

type ConnectedServer = {
  spec: McpServerSpec;
  client: Client;
  tools: { name: string; description?: string; inputSchema?: unknown }[];
};

const connected = new Map<string, ConnectedServer>();
const registry = new Map<string, McpServerSpec>();

export function loadMcpRegistry(): McpServerSpec[] {
  try {
    const file = path.join(config.root, "data", "mcp.json");
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, "utf8"));
      return data.servers || [];
    }
  } catch {}
  return [];
}

export function saveMcpRegistry(servers: McpServerSpec[]): void {
  const file = path.join(config.root, "data", "mcp.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ servers }, null, 2));
}

export async function connectMcpServer(spec: McpServerSpec): Promise<{ ok: boolean; tools?: string[]; error?: string }> {
  try {
    const client = new Client({ name: "pi-web-agent", version: "1.0.0" }, { capabilities: {} });
    if (spec.transport === "stdio") {
      const transport = new StdioClientTransport({
        command: spec.command!,
        args: spec.args || [],
        env: { ...process.env, ...spec.env } as Record<string, string>,
      });
      await client.connect(transport);
    } else {
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      const transport = new StreamableHTTPClientTransport(new URL(spec.url!));
      await client.connect(transport);
    }
    const { tools } = await client.listTools();
    connected.set(spec.id, { spec, client, tools });
    registry.set(spec.id, spec);
    return { ok: true, tools: tools.map((t) => t.name) };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export async function disconnectMcpServer(id: string): Promise<void> {
  const server = connected.get(id);
  if (server) {
    await server.client.close().catch(() => {});
    connected.delete(id);
  }
}

export function listMcpServers(): { id: string; transport: string; connected: boolean; tools: string[] }[] {
  const servers = new Map<string, { transport: string; connected: boolean; tools: string[] }>();
  for (const [id, spec] of registry) {
    servers.set(id, { id, transport: spec.transport, connected: false, tools: [] });
  }
  for (const [id, server] of connected) {
    servers.set(id, { id, transport: server.spec.transport, connected: true, tools: server.tools.map((t) => t.name) });
  }
  return [...servers.values()].map((s) => ({ id: s.id, transport: s.transport, connected: s.connected, tools: s.tools }));
}

export function createMcpTools(): ReturnType<typeof defineTool>[] {
  const tools: ReturnType<typeof defineTool>[] = [];
  for (const [serverId, server] of connected) {
    for (const tool of server.tools) {
      const toolName = `mcp_${serverId}_${tool.name.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      tools.push(
        defineTool({
          name: toolName,
          description: `[MCP:${serverId}] ${tool.description || tool.name}`,
          parameters: obj({ arguments: str() }), // simplified: JSON string of arguments
          replay: "unsafe",
          async execute({ arguments: argsJson }, _api) {
            try {
              const args = JSON.parse(argsJson || "{}");
              const result = await server.client.callTool({ name: tool.name, arguments: args });
              const text = (result.content as { type: string; text?: string }[])
                ?.map((c) => (c.type === "text" ? c.text : ""))
                .join("\n") || JSON.stringify(result);
              return { output: [{ type: "text", text }] };
            } catch (err) {
              return { output: [{ type: "text", text: `MCP tool error: ${String(err)}` }], isError: true };
            }
          },
        }),
      );
    }
  }
  return tools;
}
