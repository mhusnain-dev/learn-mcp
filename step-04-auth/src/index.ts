import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth } from "./auth";
import { createOAuthProvider, handleOAuthRoutes, createUnauthorizedResponse } from "./oauth";
import { TenantContext, getTenantContext, tenantKey, requireRole } from "./tenant";

const SERVER_INFO = { name: "learn-mcp-step-04", version: "1.0.0" };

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

function noteKeyScoped(ctx: TenantContext, id: string): string {
  return tenantKey(ctx, NOTE_PREFIX, id);
}

async function readNote(id: string, ctx: TenantContext): Promise<Note | null> {
  const raw = await env.NOTES.get(`org:${ctx.orgId}:user:${ctx.userId}:note:${id}`);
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

function toolError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

function tenantPrefix(ctx: TenantContext): string {
  return `org:${ctx.orgId}:user:${ctx.userId}:`;
}

/**
 * Builds the MCP server with the given request captured in closure.
 */
function buildServer(request: Request): McpServer {
  const server = new McpServer(SERVER_INFO);

  // Auth instance for this request
  const auth = createAuth(env.AUTH_DB);

  // Helper to get tenant context for this request
  async function getTenantCtx(): Promise<TenantContext | null> {
    return getTenantContext(request);
  }

  async function requireTenantCtx(): Promise<TenantContext> {
    const ctx = await getTenantCtx();
    if (!ctx) {
      throw new Error("UNAUTHENTICATED: Sign in required. Connect the MCP server in your client and complete the OAuth flow.");
    }
    return ctx;
  }

  // ---- Auth tools ----

  server.registerTool(
    "sign_up",
    {
      title: "Sign up",
      description:
        "Create a new account and sign in. Returns an access token (use as Bearer token for MCP clients).",
      inputSchema: z.object({
        email: z.string().email().describe("User's email address."),
        password: z.string().min(8).describe("Password (min 8 characters)."),
        name: z.string().min(1).max(100).describe("User's full name."),
      }),
      outputSchema: z.object({
        user: z.object({
          id: z.string(),
          email: z.string(),
          name: z.string(),
        }),
        sessionId: z.string(),
        accessToken: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email, password, name }) => {
      const { user, sessionId, accessToken } = await auth.signUp(email, password, name);
      return {
        content: [
          {
            type: "text",
            text: `Account created for ${user.name} (${user.email}). Access token: ${accessToken}`,
          },
        ],
        structuredContent: {
          user: { id: user.id, email: user.email, name: user.name },
          sessionId,
          accessToken,
        },
      };
    },
  );

  server.registerTool(
    "sign_in",
    {
      title: "Sign in",
      description:
        "Sign in with email and password. Returns an access token (use as Bearer token for MCP clients).",
      inputSchema: z.object({
        email: z.string().email().describe("User's email address."),
        password: z.string().min(8).describe("Password (min 8 characters)."),
      }),
      outputSchema: z.object({
        user: z.object({
          id: z.string(),
          email: z.string(),
          name: z.string(),
        }),
        sessionId: z.string(),
        accessToken: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email, password }) => {
      const { user, sessionId, accessToken } = await auth.signIn(email, password);
      return {
        content: [
          {
            type: "text",
            text: `Signed in as ${user.name} (${user.email}). Access token: ${accessToken}`,
          },
        ],
        structuredContent: {
          user: { id: user.id, email: user.email, name: user.name },
          sessionId,
          accessToken,
        },
      };
    },
  );

  server.registerTool(
    "sign_out",
    {
      title: "Sign out",
      description: "Sign out the current user.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        success: z.boolean(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      // With Bearer tokens, sign_out just returns success
      // Client should discard the access token
      return {
        content: [{ type: "text", text: "Signed out successfully. Discard your access token." }],
        structuredContent: { success: true },
      };
    },
  );

  // ---- Notes tools (scoped to tenant) ----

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
      const ctx = await requireTenantCtx();
      const listed = await env.NOTES.list({ prefix: tenantPrefix(ctx) + NOTE_PREFIX, limit: 1000 });
      const allNotes = (
        await Promise.all(
          listed.keys.map((key) => {
            const noteId = key.name.slice((tenantPrefix(ctx) + NOTE_PREFIX).length);
            return readNote(noteId, ctx);
          }),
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
      const ctx = await requireTenantCtx();
      const note = await readNote(id, ctx);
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
      const ctx = await requireTenantCtx();
      const now = new Date().toISOString();
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        text,
        tags: tags ?? [],
        createdAt: now,
        updatedAt: now,
      };
      await env.NOTES.put(`org:${ctx.orgId}:user:${ctx.userId}:note:${note.id}`, JSON.stringify(note));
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
      const ctx = await requireTenantCtx();
      const note = await readNote(id, ctx);
      if (note === null) {
        return toolError(
          `No note with id "${id}" exists, so nothing was deleted. Call list_notes to see the available note ids.`,
        );
      }
      await env.NOTES.delete(`org:${ctx.orgId}:user:${ctx.userId}:note:${id}`);
      return {
        content: [{ type: "text", text: `Deleted note "${note.title}" (${id}).` }],
        structuredContent: { deleted: true, id },
      };
    },
  );

  // Admin-only tool: list company members
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List all members in the current user's company. Only available to admins and owners.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({
          userId: z.string(),
          email: z.string(),
          name: z.string(),
          role: z.string(),
          createdAt: z.string(),
        })),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      const ctx = await requireTenantCtx();
      requireRole(ctx, "admin", "owner");
      const auth = createAuth(env.AUTH_DB);
      const members = await auth.listMembers(ctx.orgId);
      return {
        content: [
          {
            type: "text",
            text: `${members.length} member(s):\n${members.map(m => `- ${m.user.email} (${m.user.name}) — ${m.role}`).join("\n")}`,
          },
        ],
        structuredContent: {
          members: members.map(m => ({
            userId: m.user.id,
            email: m.user.email,
            name: m.user.name,
            role: m.role,
            createdAt: m.createdAt.toISOString(),
          })),
        },
      };
    },
  );

  // ---- Resources ----

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", { list: undefined }),
    {
      title: "Note",
      description: "A single saved note by id.",
      mimeType: "text/plain",
    },
    async (_uri, variables) => {
      const ctx = await requireTenantCtx();
      const id = variables.id as string;
      const note = await readNote(id, ctx);
      if (note === null) {
        return {
          contents: [
            {
              uri: `note://${id}`,
              mimeType: "text/plain",
              text: `Note not found: ${id}`,
            },
          ],
        };
      }
      const tags = note.tags.length > 0 ? `\nTags: ${note.tags.join(", ")}` : "";
      return {
        contents: [
          {
            uri: `note://${id}`,
            mimeType: "text/plain",
            text: `${note.title}\n\n${note.text}${tags}\n(id: ${note.id})`,
          },
        ],
      };
    },
  );

  server.registerResource(
    "notes_list",
    "notes://list",
    {
      title: "Notes list",
      description: "A summary list of all notes, newest first.",
      mimeType: "text/plain",
    },
    async () => {
      const ctx = await requireTenantCtx();
      const listed = await env.NOTES.list({ prefix: tenantPrefix(ctx) + NOTE_PREFIX, limit: 1000 });
      const allNotes = (
        await Promise.all(
          listed.keys.map((key) => readNote(key.name.slice((tenantPrefix(ctx) + NOTE_PREFIX).length), ctx)),
        )
      ).filter((note): note is Note => note !== null);
      const notes = allNotes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const text =
        notes.length === 0
          ? "No notes yet."
          : `${notes.length} note(s):\n${notes
              .map((note) => `- ${note.id}: ${note.title} [${note.tags.join(", ")}]`)
              .join("\n")}`;
      return {
        contents: [
          {
            uri: "notes://list",
            mimeType: "text/plain",
            text,
          },
        ],
      };
    },
  );

  // ---- Prompt ----

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize notes",
      description:
        "Return a short summary of the user's notes. Optionally filter by a tag. The model should call list_notes internally and synthesize the answer.",
      argsSchema: z.object({
        tag: z
          .string()
          .min(1)
          .max(50)
          .optional()
          .describe("Only notes with this tag. Omit to summarize all notes."),
      }),
    },
    async ({ tag }) => {
      const ctx = await requireTenantCtx();
      const listed = await env.NOTES.list({ prefix: tenantPrefix(ctx) + NOTE_PREFIX, limit: 1000 });
      const allNotes = (
        await Promise.all(
          listed.keys.map((key) => readNote(key.name.slice((tenantPrefix(ctx) + NOTE_PREFIX).length), ctx)),
        )
      ).filter((note): note is Note => note !== null);

      const notes = allNotes
        .filter((note) => tag === undefined || note.tags.includes(tag))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

      const summary =
        notes.length === 0
          ? tag === undefined
            ? "No notes to summarize."
            : `No notes tagged "${tag}".`
          : `${notes.length} note(s)${tag ? ` tagged "${tag}"` : ""}:\n${notes
              .map((note) => `- ${note.title}: ${note.text.slice(0, 120)}${note.text.length > 120 ? "…" : ""}`)
              .join("\n")}`;

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Summarize the user's notes.${tag ? ` Filter: ${tag}.` : ""}`,
            },
          },
          {
            role: "assistant",
            content: {
              type: "text",
              text: summary,
            },
          },
        ],
      };
    },
  );

  return server;
}

/**
 * Factory function that creates the MCP server per request.
 * Captures the HTTP request in closure so tool callbacks can access it.
 */
function createServerFactory() {
  return async (ctx: { requestInfo?: Request }) => {
    const request = ctx.requestInfo;
    if (!request) {
      throw new Error("No request info available in factory context");
    }
    // Build server with request captured in closure
    return buildServer(request);
  };
}

const handler = createMcpHandler(createServerFactory(), { route: "/mcp" });

// OAuth provider instance (created once per deployment)
const oauthProvider = createOAuthProvider(
  env.AUTH_DB,
  `https://learn-mcp-step-04.mymcpone.workers.dev`
);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // First, check OAuth routes
    const oauthResponse = await handleOAuthRoutes(request, oauthProvider);
    if (oauthResponse) return oauthResponse;

    // Check for MCP endpoint with authentication
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      // Check if this is an auth tool that doesn't require authentication
      let isAuthTool = false;
      try {
        const body = await request.clone().json() as { method?: string; params?: { name?: string } };
        if (body.method === "tools/call" && body.params?.name) {
          const toolName = body.params.name;
          if (["sign_in", "sign_up", "sign_out"].includes(toolName)) {
            isAuthTool = true;
          }
        }
      } catch {
        // Ignore parse errors
      }

      // Validate access token for MCP requests (except auth tools)
      if (!isAuthTool) {
        const authHeader = request.headers.get("Authorization");
        if (!authHeader) {
          return createUnauthorizedResponse(
            `https://learn-mcp-step-04.mymcpone.workers.dev`,
            "invalid_token",
            "Missing Authorization header. Provide Bearer token from OAuth flow."
          );
        }

        const parts = authHeader.split(" ");
        if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer") {
          return createUnauthorizedResponse(
            `https://learn-mcp-step-04.mymcpone.workers.dev`,
            "invalid_token",
            "Invalid Authorization header format. Use: Bearer <access_token>"
          );
        }

        const token = parts[1];
        const claims = await oauthProvider.validateAccessToken(token);
        if (!claims) {
          return createUnauthorizedResponse(
            `https://learn-mcp-step-04.mymcpone.workers.dev`,
            "invalid_token",
            "Invalid or expired access token"
          );
        }

        // Store token claims in request for tenant context
        const requestWithAuth = new Request(request, {
          headers: new Headers(request.headers),
        });
        (requestWithAuth as any).oauthClaims = claims;
        
        // Delegate to MCP handler with authenticated request
        return handler(requestWithAuth, env, ctx);
      }
    }

    // Delegate to MCP handler for auth tools and OAuth routes
    return handler(request, env, ctx);
  },
};
