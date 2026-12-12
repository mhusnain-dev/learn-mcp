https://learn-mcp-step-01.mymcpone.workers.dev/mcp

# Step 01 — Hello world

A minimal remote MCP server deployed as the Cloudflare Worker `learn-mcp-step-01`, serving Streamable HTTP at `/mcp`.

## Tools

- `greet(name)` — returns a friendly greeting for one person (read-only).
- `get_time(timezone?)` — returns the current time as an ISO timestamp and a formatted string, in UTC or any IANA timezone such as `Asia/Karachi` (read-only).

## How it works

- Each tool has a Zod 4 input schema (with a description for every field), an output schema and the correct read-only annotation, so the model gets the TypeScript type, the runtime validation and the JSON Schema from one definition.
- The server is built by `buildServer()` once per request through `createMcpHandler`, not once at module scope. That keeps concurrent requests independent: a stateless Worker request never sees another request's state.
- `get_time` validates the timezone with `Intl.DateTimeFormat` and returns a clear, recoverable error instead of throwing.
- TypeScript strict mode; Wrangler bundles with esbuild and deploys the `/mcp` route.

## Verified

- `npm run typecheck` passes.
- `npm test` passes: one test fires 20 concurrent tool calls through the handler and checks each response matches its own input (no cross-talk).
- `npx wrangler deploy --dry-run` bundles the Worker.
- Live check with `curl` against the deployed URL: `initialize` and `tools/list` return both tools, and `tools/call` for `greet` returned `Hello, Husnain! Welcome to Stockroom.`
- Worked in Claude (`claude.png`) and in ChatGPT as a custom MCP server (`chatgpt.png`), both calling `greet`.

## Reflection

- What I learned: how an MCP server exposes tools over Streamable HTTP, and why the server must be created per request so concurrent calls cannot share state.
- What was hard and how I got past it: the SDK v2 API differs from older examples, and Wrangler needed a fresh login; I leaned on the type checker, a concurrency test and a live `curl` call before deploying.
- What I will learn next on my own: how to design tool names, descriptions and schemas that make a model pick the right tool.
