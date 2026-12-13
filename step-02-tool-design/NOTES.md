https://learn-mcp-step-02.mymcpone.workers.dev/mcp

# Step 02 — Designing Good Tools

A notes toolset (`list_notes`, `get_note`, `create_note`, `delete_note`) stored in Cloudflare Workers KV, with tight Zod schemas, structured output, tool annotations and recoverable errors.

## Tools

| Tool | Purpose | Annotations |
|---|---|---|
| `list_notes(tag?, limit?)` | List notes, newest first, optional tag filter | `readOnlyHint: true` |
| `get_note(id)` | Read one note by id | `readOnlyHint: true` |
| `create_note(title, text, tags?)` | Save a new note, return its id | `destructiveHint: false` |
| `delete_note(id)` | Permanently delete a note | `destructiveHint: true` |

## How it works

- **Workers KV** (`env.NOTES`) stores notes with keys `note:<uuid>`. KV is eventually consistent (up to ~1 min), which is fine for notes; business data moves to Neon in Step 05.
- The server is built per request by `createMcpHandler(buildServer)`. Tools read `env` from `cloudflare:workers`, so every request sees the current bindings — no module-level state can leak between calls.
- Every tool has a Zod 4 input schema (required fields, string length limits, enums where useful) that doubles as the JSON Schema the model sees.
- Output schemas return structured content alongside a short text summary.
- Errors are recoverable: missing notes return an `isError` response that tells the model to call `list_notes` instead of throwing.
- A deliberately bad `notes` tool (`src/bad-example.ts`) is kept for the before/after comparison: vague name, catch-all schema, no description, no annotations, no structured output.

## Verified

- `npm run typecheck` passes.
- `npm test` passes (5 tests: tool list, CRUD, tag filter, errors, 10 concurrent creates with no cross-talk).
- Live check: `tools/list` advertises all 4 tools; `create_note` + `list_notes` + `get_note` + `delete_note` work end-to-end.
- Worked in Claude (`claude.png`) and ChatGPT (`chatgpt.png`): model correctly picked `create_note` and `list_notes` from natural language prompts.

## Reflection

- What I learned: tool names and descriptions are the only interface the model sees; tight schemas and annotations make the difference between a tool the model calls correctly and one it never picks.
- What was hard and how I got past it: deciding the right granularity (separate `list_notes` + `get_note` vs. one `notes` tool) — the book's lesson 17.2 and the concurrency test forced the decision.
- What I will learn next on my own: how resources and prompts extend the same data in different shapes (Step 03).
