import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const SERVER_INFO = { name: "learn-mcp-step-01", version: "1.0.0" };

/**
 * Builds a fresh MCP server for one request.
 *
 * The handler calls this once per request, so nothing about a request may live
 * at module scope. If the server were built once at module level, concurrent
 * requests would share it and could see each other's state.
 */
function buildServer(): McpServer {
  const server = new McpServer(SERVER_INFO);

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for a person by name. Use this when the user asks for a greeting or a hello message.",
      inputSchema: z.object({
        name: z.string().min(1).describe("The name of the person to greet"),
      }),
      outputSchema: z.object({
        greeting: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time. Use this when the user asks what time or date it is, optionally in an IANA timezone such as Asia/Karachi.",
      inputSchema: z.object({
        timezone: z
          .string()
          .optional()
          .describe("An IANA timezone name, for example Asia/Karachi. Defaults to UTC."),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        iso: z.string(),
        formatted: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: tz,
        }).format(now);
      } catch {
        return {
          content: [{ type: "text", text: `Unknown IANA timezone: ${tz}` }],
          isError: true,
        };
      }

      return {
        content: [{ type: "text", text: `${formatted} (${tz})` }],
        structuredContent: { timezone: tz, iso: now.toISOString(), formatted },
      };
    },
  );

  return server;
}

const handler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
  fetch: handler,
};
