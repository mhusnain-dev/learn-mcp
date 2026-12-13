import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed notes tool, kept only for Step 02's before/after
 * comparison in NOTES.md. It is NOT registered on the server.
 *
 * Everything that makes a tool hard for a model to use is here: a vague name,
 * no description, an optional catch-all input with no constraints, no
 * annotations and no structured output.
 */
export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    "notes",
    {
      inputSchema: z.object({
        q: z.string().optional(),
      }),
    },
    async (input) => ({
      content: [{ type: "text", text: JSON.stringify(input) }],
    }),
  );
}
