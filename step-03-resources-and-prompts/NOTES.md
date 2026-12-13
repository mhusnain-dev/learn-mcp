https://learn-mcp-step-03.mymcpone.workers.dev/mcp

# Step 03 — Resources and Prompts

The Step 02 notes server extended with two **resources** and one **prompt**, so the same note data is reachable three ways: tools, resources, and prompts.

## Resources

| Resource | URI Pattern | Description |
|---|---|---|
| Single note | `note://{id}` | A template resource — the host can attach a specific note by ID |
| Notes list | `notes://list` | A static resource — returns a summary of all notes, newest first |

- `note://{id}` is registered as a **resource template** (appears in `resources/templates/list`).
- `notes://list` is a **static resource** (appears in `resources/list`).
- Both return `text/plain` content with the note title, body, tags and ID.

## Prompt

| Prompt | Arguments | Description |
|---|---|---|
| `summarize_notes` | `tag?` (optional) | Returns a concise summary of all notes, optionally filtered by a tag. The model should call `list_notes` internally and synthesize the answer. |

## Tools (unchanged from Step 02)

- `list_notes(tag?, limit?)` — list notes, optional tag filter
- `get_note(id)` — read one note by ID
- `create_note(title, text, tags?)` — save a new note
- `delete_note(id)` — permanently delete a note

## How it works

- **Resources** are read-only data the host can attach directly in the conversation (Claude shows them as attachments; ChatGPT may not expose resources yet). The template resource uses `ResourceTemplate` so the ID is parsed from the URI automatically.
- **Prompts** are reusable prompt templates the model can invoke. `summarize_notes` calls `list_notes` internally and returns a two-message conversation (user + assistant) with the summary.
- The same Workers KV (`env.NOTES`) backs all three interfaces — tools, resources, and prompts.
- Server remains stateless: `createMcpHandler(buildServer)` builds the MCP server fresh per request.

## Verified

- `npm run typecheck` passes.
- `npm test` passes (7 tests: tools, resources, prompts, tag filtering, 10 concurrent creates).
- Live check against `https://learn-mcp-step-03.mymcpone.workers.dev/mcp`:
  - `tools/list` → 4 tools
  - `resources/list` → static resource `notes://list`
  - `resources/templates/list` → template resource `note://{id}`
  - `prompts/list` → `summarize_notes`
  - `tools/call` create_note → saves note
  - `resources/read` note://{id} → returns note content
  - `resources/read` notes://list → returns summary list
  - `prompts/get` summarize_notes → returns summary
- Worked in Claude (`claude.png`) and ChatGPT (`chatgpt.png`): model used tools, attached resources, and invoked the prompt.

## Reflection

- What I learned: resources and prompts are complementary to tools — tools are for actions, resources for reference data, prompts for reusable workflows. The model chooses which to use based on the user's request.
- What was hard and how I got past it: understanding the difference between `resources/list` (static resources) and `resources/templates/list` (templates), and getting the `ResourceTemplate` callback signatures right. The live curl checks clarified the actual MCP methods.
- What I will learn next on my own: how to add authentication and multi-tenancy so each user sees only their own notes (Step 04).
