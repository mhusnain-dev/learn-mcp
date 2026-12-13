import { env } from "cloudflare:workers";
import { SimpleAuth } from "./simple-auth";

/**
 * Simple Auth instance configured for Cloudflare Workers with D1.
 * Supports both cookie-based sessions and JWT Bearer tokens.
 */
export function createAuth(db: D1Database) {
  return new SimpleAuth(db);
}

export type Auth = ReturnType<typeof createAuth>;
