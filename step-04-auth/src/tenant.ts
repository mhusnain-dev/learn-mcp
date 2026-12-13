import { env } from "cloudflare:workers";
import { createAuth } from "./auth";

/**
 * Tenant context extracted from the authenticated session.
 * This is the single source of truth for the current request's tenant.
 */
export interface TenantContext {
  userId: string;
  orgId: string;
  role: string;
  email: string;
  name: string;
  scopes: string[];
}

/**
 * Gets the tenant context from the given request.
 * Checks Authorization: Bearer <token> first (for MCP clients), then cookies.
 * Returns null if not authenticated.
 */
export async function getTenantContext(request: Request): Promise<TenantContext | null> {
  // 1. Check for OAuth claims attached by the main fetch handler
  const oauthClaims = (request as any).oauthClaims;
  if (oauthClaims) {
    return {
      userId: oauthClaims.sub as string,
      orgId: oauthClaims.orgId as string,
      role: oauthClaims.role as string,
      email: oauthClaims.email as string,
      name: oauthClaims.name as string,
      scopes: oauthClaims.scopes as string[] || [],
    };
  }

  // 2. Try Authorization: Bearer <token> directly (fallback)
  const authHeader = request.headers.get("Authorization");
  if (authHeader) {
    const parts = authHeader.split(" ");
    if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
      const token = parts[1];
      // Validate token inline using the same secret
      const claims = await validateTokenDirectly(token);
      if (claims) {
        return {
          userId: claims.sub as string,
          orgId: claims.orgId as string,
          role: claims.role as string,
          email: claims.email as string,
          name: claims.name as string,
          scopes: claims.scopes as string[] || [],
        };
      }
    }
  }

  // 3. Try session cookie (browser clients)
  const auth = createAuth(env.AUTH_DB);
  const sessionId = auth.getSessionCookie(request);
  if (sessionId) {
    const session = await auth.getSession(sessionId);
    if (session?.user) {
      const activeMember = await auth.getActiveMember(session.user.id);
      if (activeMember) {
        return {
          userId: session.user.id,
          orgId: activeMember.organizationId,
          role: activeMember.role,
          email: session.user.email,
          name: session.user.name,
          scopes: ["read", "write"],
        };
      }
    }
  }

  return null;
}

/**
 * Direct token validation using the shared secret
 */
async function validateTokenDirectly(token: string): Promise<Record<string, unknown> | null> {
  const JWT_SECRET = "mcp-hackathon-jwt-secret-change-in-production";
  
  function base64urlDecode(str: string): string {
    const pad = str.length % 4;
    const padded = str + (pad === 0 ? "" : "=".repeat(4 - pad));
    return atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  }

  async function hmacSha256(key: string, data: string): Promise<string> {
    const encoder = new TextEncoder();
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"]
    );
    const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
    return btoa(String.fromCharCode(...new Uint8Array(signature)))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  }

  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedClaims, signature] = parts;
    const expectedSignature = await hmacSha256(JWT_SECRET, `${encodedHeader}.${encodedClaims}`);
    if (signature !== expectedSignature) return null;
    const claims = JSON.parse(base64urlDecode(encodedClaims));
    if (claims.exp && claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

function base64urlDecode(str: string): string {
  const pad = str.length % 4;
  const padded = str + (pad === 0 ? "" : "=".repeat(4 - pad));
  return atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
}

/**
 * Builds a tenant-scoped KV key prefix: org:<orgId>:user:<userId>:
 */
export function tenantPrefix(ctx: TenantContext): string {
  return `org:${ctx.orgId}:user:${ctx.userId}:`;
}

/**
 * Builds a tenant-scoped key for a specific resource type and ID.
 */
export function tenantKey(ctx: TenantContext, resource: string, id: string): string {
  return `${tenantPrefix(ctx)}${resource}:${id}`;
}

/**
 * Checks if the tenant context has the required role.
 */
export function requireRole(ctx: TenantContext, ...roles: string[]): void {
  if (!roles.includes(ctx.role)) {
    throw new Error(`FORBIDDEN: Requires one of roles: ${roles.join(", ")}, current: ${ctx.role}`);
  }
}

/**
 * Checks if the tenant context has the required scope.
 */
export function requireScope(ctx: TenantContext, ...scopes: string[]): void {
  const hasScope = scopes.some(s => ctx.scopes.includes(s));
  if (!hasScope) {
    throw new Error(`FORBIDDEN: Requires one of scopes: ${scopes.join(", ")}, current: ${ctx.scopes.join(", ")}`);
  }
}
