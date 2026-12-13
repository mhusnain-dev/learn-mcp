import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

const SERVER_INFO = { name: "learn-mcp-step-02", version: "1.0.0" };

/**
 * Notes live in Workers KV, not in the Worker's memory: Cloudflare may run many
 * copies of this Worker, so anything kept in a module-level variable could
 * disappear between two calls or never reach the copy that answers next.
 *
 * `createMcpHandler` builds the MCP server fresh for each request and does not
 * pass the bindings to the factory, so tools read `env` from
 * `cloudflare:workers` (Cloudflare exposes the current request's bindings
 * there).
 */
const NOTE_PREFIX = "note:";

const NoteSchema = z.object({
  id: z.string(),
  title: z.string(),
  text: z.string(),
  tags: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const NoteSummarySchema = NoteSchema.pick({
  id: true,
  title: true,
  tags: true,
  updatedAt: true,
});

type Note = z.infer<typeof NoteSchema>;
type NoteSummary = z.infer<typeof NoteSummarySchema>;

function noteKey(id: string): string {
  return `${NOTE_PREFIX}${id}`;
}

async function readNote(id: string): Promise<Note | null> {
  const raw = await env.NOTES.get(noteKey(id));
  if (raw === null) return null;
  try {
    return NoteSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function toSummary(note: Note): NoteSummary {
  return {
    id: note.id,
    title: note.title,
    tags: note.tags,
    updatedAt: note.updatedAt,
  };
}

/** Errors the model can act on, instead of a thrown exception. */
function toolError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

function buildServer(): McpServer {
  const server = new McpServer(SERVER_INFO);

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List the user's saved notes, newest first. Use when the user asks to see, show, list or find their notes, optionally filtered by a tag.",
      inputSchema: z.object({
        tag: z
          .string()
          .min(1)
          .max(50)
          .optional()
          .describe("Only notes carrying this exact tag. Omit to list all notes."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum number of notes to return (1-50)."),
      }),
      outputSchema: z.object({
        notes: z.array(NoteSummarySchema),
        total: z.number(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ tag, limit }) => {
      // KV lists keys only, so fetch the note values for the matching keys.
      const listed = await env.NOTES.list({ prefix: NOTE_PREFIX, limit: 1000 });
      const allNotes = (
        await Promise.all(
          listed.keys.map((key) => readNote(key.name.slice(NOTE_PREFIX.length))),
        )
      ).filter((note): note is Note => note !== null);

      const notes = allNotes
        .filter((note) => tag === undefined || note.tags.includes(tag))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const page = notes.slice(0, limit);

      const text =
        page.length === 0
          ? tag === undefined
            ? "No notes yet. Use create_note to save one."
            : `No notes tagged "${tag}".`
          : `${page.length} of ${notes.length} note(s):\n${page
              .map((note) => `- ${note.id}: ${note.title} [${note.tags.join(", ")}]`)
              .join("\n")}`;

      return {
        content: [{ type: "text", text }],
        structuredContent: { notes: page.map(toSummary), total: notes.length },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Read one note by its id. Use when the user asks to open, read or show a specific note and its id is known. If the id is unknown, call list_notes first.",
      inputSchema: z.object({
        id: z
          .string()
          .min(1)
          .max(100)
          .describe("The note id returned by list_notes or create_note."),
      }),
      outputSchema: NoteSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await readNote(id);
      if (note === null) {
        return toolError(
          `No note with id "${id}" exists. Call list_notes to see the available note ids.`,
        );
      }
      const tags = note.tags.length > 0 ? `\nTags: ${note.tags.join(", ")}` : "";
      return {
        content: [
          {
            type: "text",
            text: `${note.title}\n\n${note.text}${tags}\n(id: ${note.id})`,
          },
        ],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new note and return its id. Use when the user asks to add, save, create, write down or remember a note.",
      inputSchema: z.object({
        title: z.string().min(1).max(200).describe("Short note title."),
        text: z.string().min(1).max(10_000).describe("The note body."),
        tags: z
          .array(z.string().min(1).max(50))
          .max(10)
          .optional()
          .describe("Optional tags for filtering later, for example [\"sales\"]."),
      }),
      outputSchema: NoteSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, text, tags }) => {
      const now = new Date().toISOString();
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        text,
        tags: tags ?? [],
        createdAt: now,
        updatedAt: now,
      };
      await env.NOTES.put(noteKey(note.id), JSON.stringify(note));
      return {
        content: [
          {
            type: "text",
            text: `Saved note "${note.title}" with id ${note.id}.`,
          },
        ],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by its id. Only use when the user explicitly asks to delete or remove a note, because this cannot be undone.",
      inputSchema: z.object({
        id: z
          .string()
          .min(1)
          .max(100)
          .describe("The id of the note to delete."),
      }),
      outputSchema: z.object({
        deleted: z.boolean(),
        id: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await readNote(id);
      if (note === null) {
        return toolError(
          `No note with id "${id}" exists, so nothing was deleted. Call list_notes to see the available note ids.`,
        );
      }
      await env.NOTES.delete(noteKey(id));
      return {
        content: [{ type: "text", text: `Deleted note "${note.title}" (${id}).` }],
        structuredContent: { deleted: true, id },
      };
    },
  );

  return server;
}

const handler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
  fetch: handler,
};
