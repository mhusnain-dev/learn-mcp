# Step 00 — Readiness check

Tool versions (checked 2026-12-09):

| Tool | Version |
| --- | --- |
| node | v24.23.0 (Node 24 LTS, via nvm) |
| npm | 11.21.3 |
| git | 2.53.0 |
| npx wrangler | 4.172.1 |
| OS | Ubuntu 26.04.1 LTS (x86_64) |

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | Forked and cloned the repo with the git CLI (GitHub Desktop is not available on Linux); I read the diff, committed, tagged and pushed myself. |
| 2. The terminal | Yes | Ran `node --version`, `npm --version`, `git --version` and `npx wrangler --version`; set and read back `STOCKROOM_ENV`, and saw it disappear in a new shell. |
| 3. Reading TypeScript | Yes | Predicted the Zod `checkStock` function: a non-integer quantity fails validation before any request; `await` waits on the `fetch` promise; a 404 returns `ok: false`. |
| 4. HTTP, JSON and APIs | Yes | `curl -i https://api.github.com/repos/panaversity/learn-mcp` returned `200`, `content-type: application/json`, `default_branch: main`; a missing repo returns `404`. |
| 5. SQL basics | Yes | Read the `JOIN … WHERE … GROUP BY` query: one row, `Karachi Foods | 500`; the 50 order is filtered before grouping, and `customer_id` is the foreign key to `customers.id`. |
| 6. Keeping secrets safe | Yes | `.dev.vars` is git-ignored and only `.dev.vars.example` is committed; production secrets go in with `wrangler secret put`; a leaked key is rotated first, not just deleted from history. |
| 7. Working with Claude in a Claude project | Yes | Set up a proper Claude project with the local `learn-mcp` folder and my GitHub fork added, with project instructions that say never to commit or push; verified plan-first and permission prompts in a new thread. (Claude and ChatGPT also serve as the MCP clients for each step's screenshots.) |

## Reflection

- What I learned: I can pass the readiness checks, and keeping the toolchain (Node 24, git, wrangler) correct up front saves debugging later.
- What was hard and how I got past it: my machine still pointed at system Node 22, so I installed Node 24 with nvm and pinned the path so the build tools use it.
- What I will learn next on my own: how to design, deploy and test a remote MCP server on Cloudflare.
