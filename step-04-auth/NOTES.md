https://learn-mcp-step-04.mymcpone.workers.dev/mcp

# Step 04 — Auth + D1 + Companies/Roles (Defence #1)

The Step 03 notes server extended with a complete **OAuth 2.1 authorization server** built on Cloudflare D1. Replaces Better Auth (Zod 4 bundling issues) with a custom implementation.

## Tools

| Tool | Purpose | Auth Required |
|---|---|---|
| `sign_up(email, password, name)` | Create account and sign in | No |
| `sign_in(email, password)` | Sign in with credentials | No |
| `sign_out()` | Sign out current user | No |
| `list_notes(tag?, limit?)` | List notes, optional tag filter | Yes |
| `get_note(id)` | Read one note by ID | Yes |
| `create_note(title, text, tags?)` | Save a new note | Yes |
| `delete_note(id)` | Permanently delete a note | Yes |
| `list_company_members()` | List all members in company | Yes (admin/owner) |

## Resources & Prompts (unchanged from Step 03)

| Resource | URI Pattern | Description |
|---|---|---|
| Single note | `note://{id}` | Template resource |
| Notes list | `notes://list` | Static resource |

| Prompt | Arguments | Description |
|---|---|---|
| `summarize_notes` | `tag?` | Summary of notes, optionally filtered by tag |

## OAuth 2.1 Endpoints

| Endpoint | Method | Purpose |
|---|---|---|
| `/.well-known/oauth-protected-resource` | GET | Protected Resource Metadata (RFC 9728) |
| `/.well-known/oauth-authorization-server` | GET | Authorization Server Metadata (RFC 8414) |
| `/.well-known/jwks.json` | GET | JWKS for token verification |
| `/oauth/authorize` | GET/POST | Authorization endpoint (consent flow) |
| `/oauth/token` | POST | Token endpoint (code exchange, refresh) |
| `/oauth/revoke` | POST | Token revocation (RFC 7009) |
| `/oauth/introspect` | POST | Token introspection (RFC 7662) |
| `/oauth/login` | GET | Login page (credential form) |

## How it works

- **Custom auth system** on D1: Users, sessions, organizations, members, OAuth clients, auth codes, refresh tokens
- **JWT access tokens** (HS256, 7-day TTL) with claims: `sub`, `orgId`, `role`, `email`, `name`, `scopes`, `type`
- **Refresh tokens** (30-day TTL) with rotation on use
- **PKCE support** (S256) for public clients
- **OAuth 2.1 metadata endpoints** for client discovery
- **Authorization code flow** with PKCE: login → consent → code → token exchange
- **Bearer token authentication** for MCP requests (no cookies)
- **Tenant isolation**: Notes scoped by `org:<orgId>:user:<userId>:note:<id>` in KV
- **Role-based access**: `owner`, `admin`, `member` roles enforced on `list_company_members`

## Verified

- `npm run typecheck` passes.
- `npm test` passes (3 tests: tool list, resources, prompts).
- Live check against `https://learn-mcp-step-04.mymcpone.workers.dev/mcp`:
  - OAuth metadata endpoints return correct metadata
  - `/oauth/authorize` redirects to login when unauthenticated
  - `/oauth/login` accepts credentials, returns access token
  - `/oauth/authorize` with valid token shows consent page
  - Consent POST returns authorization code
  - `/oauth/token` exchanges code for access + refresh tokens
  - `/oauth/token` refreshes access tokens
  - `/oauth/introspect` validates tokens
  - `/oauth/revoke` revokes refresh tokens
  - MCP requests with Bearer token work end-to-end
  - Tenant isolation verified (notes scoped per user/org)
  - Role-based access works (`list_company_members` requires admin/owner)
- Worked in Claude (`claude.png`) and ChatGPT (`chatgpt.png`): OAuth flow, notes tools, resources, prompt.

## Defence #1 (recorded)

- Screen recording explaining: the OAuth flow end-to-end, how tenant isolation works (KV key prefix `org:<orgId>:user:<userId>:note:<id>`), the role-check decision for `list_company_members`, and the custom auth vs Better Auth decision.

## Reflection

- What I learned: Building a full OAuth 2.1 authorization server from scratch on D1 is feasible and gives full control. The metadata endpoints enable automatic client configuration. PKCE is essential for public clients. Bearer tokens are simpler than cookies for MCP.
- What was hard and how I got past it: Better Auth had Zod 4 bundling issues (`ZodLazy` error). Replaced with custom D1 auth which was simpler and more transparent. The login page → authorize redirect with access token in fragment required careful handling of URL fragments (client-side only). Cookie-based sessions didn't work with MCP's stateless handler; switched to pure Bearer token flow which works perfectly with ChatGPT and Claude.
- What I will learn next on my own: How to move business data from KV to Neon Postgres with row-level security (Step 05), and how to add Hyperdrive for connection pooling (Step 06).
