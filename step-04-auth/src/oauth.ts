import { env } from "cloudflare:workers";
import { createAuth } from "./auth";
import { createHash, randomBytes } from "crypto";

/**
 * OAuth 2.1 implementation for MCP server.
 * Uses Bearer tokens for session management (no cookies).
 * Works with ChatGPT's OAuth flow expectations.
 */

const JWT_SECRET = "mcp-hackathon-jwt-secret-change-in-production";
const AUTH_CODE_TTL = 60 * 10; // 10 minutes
const ACCESS_TOKEN_TTL = 60 * 60 * 24 * 7; // 7 days
const REFRESH_TOKEN_TTL = 60 * 60 * 24 * 30; // 30 days

interface AuthCode {
  code: string;
  clientId: string;
  redirectUri: string;
  userId: string;
  orgId: string;
  role: string;
  email: string;
  name: string;
  scopes: string[];
  expiresAt: number;
  pkceChallenge?: string;
  pkceChallengeMethod?: string;
}

interface RefreshToken {
  token: string;
  clientId: string;
  userId: string;
  orgId: string;
  role: string;
  email: string;
  name: string;
  scopes: string[];
  expiresAt: number;
}

function generateId(): string {
  return randomBytes(16).toString("hex");
}

function generateCode(): string {
  return randomBytes(32).toString("base64url");
}

function base64urlEncode(str: string): string {
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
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
  return base64urlEncode(String.fromCharCode(...new Uint8Array(signature)));
}

async function createJWT(payload: Record<string, unknown>, ttlSeconds: number): Promise<string> {
  const header = { alg: "HS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const claims = { ...payload, iat: now, exp: now + ttlSeconds };
  const encodedHeader = base64urlEncode(JSON.stringify(header));
  const encodedClaims = base64urlEncode(JSON.stringify(claims));
  const signature = await hmacSha256(JWT_SECRET, `${encodedHeader}.${encodedClaims}`);
  return `${encodedHeader}.${encodedClaims}.${signature}`;
}

async function verifyJWT(token: string): Promise<Record<string, unknown> | null> {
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

export class OAuth21Provider {
  private db: D1Database;
  private baseUrl: string;

  constructor(db: D1Database, baseUrl: string) {
    this.db = db;
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  /**
   * Protected Resource Metadata - RFC 9728
   * GET /.well-known/oauth-protected-resource
   */
  getProtectedResourceMetadata(): object {
    return {
      resource: this.baseUrl,
      authorization_servers: [`${this.baseUrl}`],
      bearer_methods_supported: ["header"],
      resource_documentation: `${this.baseUrl}/docs`,
      scopes_supported: ["read", "write", "admin"],
    };
  }

  /**
   * Authorization Server Metadata - RFC 8414
   * GET /.well-known/oauth-authorization-server
   */
  getAuthorizationServerMetadata(): object {
    return {
      issuer: this.baseUrl,
      authorization_endpoint: `${this.baseUrl}/oauth/authorize`,
      token_endpoint: `${this.baseUrl}/oauth/token`,
      revocation_endpoint: `${this.baseUrl}/oauth/revoke`,
      introspection_endpoint: `${this.baseUrl}/oauth/introspect`,
      jwks_uri: `${this.baseUrl}/.well-known/jwks.json`,
      registration_endpoint: `${this.baseUrl}/oauth/register`,
      scopes_supported: ["read", "write", "admin", "openid", "profile", "email"],
      response_types_supported: ["code"],
      response_modes_supported: ["query", "fragment"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
      code_challenge_methods_supported: ["S256"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["HS256"],
      service_documentation: `${this.baseUrl}/docs`,
      ui_locales_supported: ["en"],
    };
  }

  /**
   * JWKS endpoint for token verification
   * GET /.well-known/jwks.json
   */
  async getJWKS(): Promise<object> {
    return { keys: [] };
  }

  /**
   * Authorization endpoint - GET /oauth/authorize
   * Expects access token in URL fragment or query parameter (from login page)
   */
  async handleAuthorize(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const params = url.searchParams;

    const clientId = params.get("client_id");
    const redirectUri = params.get("redirect_uri");
    const responseType = params.get("response_type");
    const scope = params.get("scope") || "read";
    const state = params.get("state");
    const codeChallenge = params.get("code_challenge");
    const codeChallengeMethod = params.get("code_challenge_method");
    const accessToken = params.get("access_token"); // From login page redirect

    // Validate required parameters
    if (!clientId || !redirectUri || responseType !== "code") {
      return this.errorResponse(redirectUri, "invalid_request", "Missing required parameters", state);
    }

    // Validate redirect_uri
    try {
      new URL(redirectUri);
    } catch {
      return this.errorResponse(redirectUri, "invalid_request", "Invalid redirect_uri", state);
    }

    // Check PKCE
    if (codeChallenge && codeChallengeMethod !== "S256") {
      return this.errorResponse(redirectUri, "invalid_request", "Unsupported code_challenge_method", state);
    }

    // Get or create OAuth client
    await this.ensureClient(clientId, redirectUri);

    // Validate access token (from login page redirect)
    let userId: string | null = null;
    let orgId: string | null = null;
    let role: string | null = null;
    let email: string | null = null;
    let name: string | null = null;

    if (accessToken) {
      const claims = await this.validateAccessToken(accessToken);
      if (claims) {
        userId = claims.sub as string;
        orgId = claims.orgId as string;
        role = claims.role as string;
        email = claims.email as string;
        name = claims.name as string;
      }
    }

    // If not authenticated, redirect to login page with OAuth params
    if (!userId) {
      const loginUrl = new URL(`${this.baseUrl}/oauth/login`);
      loginUrl.searchParams.set("client_id", clientId);
      loginUrl.searchParams.set("redirect_uri", redirectUri);
      loginUrl.searchParams.set("scope", scope);
      if (state) loginUrl.searchParams.set("state", state);
      if (codeChallenge) loginUrl.searchParams.set("code_challenge", codeChallenge);
      if (codeChallengeMethod) loginUrl.searchParams.set("code_challenge_method", codeChallengeMethod);
      return Response.redirect(loginUrl.toString(), 302);
    }

    // User is authenticated - show consent page
    return this.showConsentPage(request, {
      clientId,
      redirectUri,
      scope,
      state,
      codeChallenge,
      codeChallengeMethod,
      user: { id: userId, email, name, orgId, role },
      accessToken,
    });
  }

  /**
   * Handle consent form submission (POST /oauth/authorize)
   */
  async handleAuthorizePost(request: Request): Promise<Response> {
    const formData = await request.formData();
    const action = formData.get("action"); // "allow" or "deny"
    const clientId = formData.get("client_id") as string;
    const redirectUri = formData.get("redirect_uri") as string;
    const scope = formData.get("scope") as string;
    const state = formData.get("state") as string;
    const codeChallenge = formData.get("code_challenge") as string;
    const codeChallengeMethod = formData.get("code_challenge_method") as string;
    const accessToken = formData.get("access_token") as string;

    // Validate access token
    const claims = accessToken ? await this.validateAccessToken(accessToken) : null;
    if (!claims) {
      return this.errorResponse(redirectUri, "login_required", "User not authenticated", state);
    }

    const activeMember = await this.getActiveMember(claims.sub as string);
    if (!activeMember) {
      return this.errorResponse(redirectUri, "access_denied", "No organization found", state);
    }

    if (action === "deny") {
      return this.errorResponse(redirectUri, "access_denied", "User denied consent", state);
    }

    // Create authorization code
    const code = generateCode();
    const now = Date.now();
    const scopes = scope.split(" ").filter(Boolean);

    await this.db.prepare(`
      INSERT INTO oauth_auth_codes (code, client_id, redirect_uri, user_id, org_id, role, email, name, scopes, expires_at, pkce_challenge, pkce_challenge_method)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      code,
      clientId,
      redirectUri,
      claims.sub,
      activeMember.organizationId,
      activeMember.role,
      claims.email,
      claims.name,
      JSON.stringify(scopes),
      now + AUTH_CODE_TTL * 1000,
      codeChallenge || null,
      codeChallengeMethod || null
    ).run();

    // Redirect back to client with code
    const redirectUrl = new URL(redirectUri);
    redirectUrl.searchParams.set("code", code);
    if (state) redirectUrl.searchParams.set("state", state);
    return Response.redirect(redirectUrl.toString(), 302);
  }

  /**
   * Token endpoint - POST /oauth/token
   */
  async handleToken(request: Request): Promise<Response> {
    const contentType = request.headers.get("content-type") || "";
    let params: Record<string, string> = {};

    if (contentType.includes("application/json")) {
      params = await request.json();
    } else if (contentType.includes("application/x-www-form-urlencoded")) {
      const formData = await request.formData();
      for (const [key, value] of formData.entries()) {
        params[key] = value as string;
      }
    } else {
      return new Response(JSON.stringify({ error: "unsupported_media_type" }), {
        status: 415,
        headers: { "content-type": "application/json" },
      });
    }

    const grantType = params.grant_type;

    if (grantType === "authorization_code") {
      return this.handleAuthorizationCodeGrant(params);
    } else if (grantType === "refresh_token") {
      return this.handleRefreshTokenGrant(params);
    } else {
      return new Response(JSON.stringify({ error: "unsupported_grant_type" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
  }

  private async handleAuthorizationCodeGrant(params: Record<string, string>): Promise<Response> {
    const code = params.code;
    const clientId = params.client_id;
    const redirectUri = params.redirect_uri;
    const codeVerifier = params.code_verifier;

    if (!code || !clientId || !redirectUri) {
      return this.tokenError("invalid_request", "Missing required parameters");
    }

    // Get auth code
    const codeRow = await this.db.prepare(`
      SELECT * FROM oauth_auth_codes WHERE code = ? AND expires_at > ?
    `).bind(code, Date.now()).first();

    if (!codeRow) {
      return this.tokenError("invalid_grant", "Invalid or expired authorization code");
    }

    if (codeRow.client_id !== clientId) {
      return this.tokenError("invalid_grant", "Client ID mismatch");
    }

    if (codeRow.redirect_uri !== redirectUri) {
      return this.tokenError("invalid_grant", "Redirect URI mismatch");
    }

    // Verify PKCE
    if (codeRow.pkce_challenge) {
      if (!codeVerifier) {
        return this.tokenError("invalid_grant", "PKCE code_verifier required");
      }
      const encoder = new TextEncoder();
      const hash = await crypto.subtle.digest("SHA-256", encoder.encode(codeVerifier));
      const challenge = base64urlEncode(String.fromCharCode(...new Uint8Array(hash)));
      if (challenge !== codeRow.pkce_challenge) {
        return this.tokenError("invalid_grant", "Invalid PKCE code_verifier");
      }
    }

    // Delete used code
    await this.db.prepare("DELETE FROM oauth_auth_codes WHERE code = ?").bind(code).run();

    // Create access token
    const accessToken = await createJWT({
      sub: codeRow.user_id,
      orgId: codeRow.org_id,
      role: codeRow.role,
      email: codeRow.email,
      name: codeRow.name,
      scopes: JSON.parse(codeRow.scopes as string),
      type: "access",
    }, ACCESS_TOKEN_TTL);

    // Create refresh token
    const refreshToken = await createJWT({
      sub: codeRow.user_id,
      orgId: codeRow.org_id,
      role: codeRow.role,
      email: codeRow.email,
      name: codeRow.name,
      scopes: JSON.parse(codeRow.scopes as string),
      type: "refresh",
    }, REFRESH_TOKEN_TTL);

    // Store refresh token
    await this.db.prepare(`
      INSERT INTO oauth_refresh_tokens (token, client_id, user_id, org_id, role, email, name, scopes, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      refreshToken,
      clientId,
      codeRow.user_id,
      codeRow.org_id,
      codeRow.role,
      codeRow.email,
      codeRow.name,
      codeRow.scopes,
      Date.now() + REFRESH_TOKEN_TTL * 1000
    ).run();

    return new Response(JSON.stringify({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL,
      refresh_token: refreshToken,
      scope: JSON.parse(codeRow.scopes as string).join(" "),
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  private async handleRefreshTokenGrant(params: Record<string, string>): Promise<Response> {
    const refreshToken = params.refresh_token;
    const clientId = params.client_id;

    if (!refreshToken) {
      return this.tokenError("invalid_request", "Missing refresh_token");
    }

    const claims = await verifyJWT(refreshToken);
    if (!claims || claims.type !== "refresh") {
      return this.tokenError("invalid_grant", "Invalid refresh token");
    }

    // Check if refresh token exists in DB and not revoked
    const tokenRow = await this.db.prepare(`
      SELECT * FROM oauth_refresh_tokens WHERE token = ? AND expires_at > ? AND revoked = 0
    `).bind(refreshToken, Date.now()).first();

    if (!tokenRow || tokenRow.client_id !== clientId) {
      return this.tokenError("invalid_grant", "Invalid or revoked refresh token");
    }

    // Create new access token
    const accessToken = await createJWT({
      sub: claims.sub,
      orgId: claims.orgId,
      role: claims.role,
      email: claims.email,
      name: claims.name,
      scopes: claims.scopes,
      type: "access",
    }, ACCESS_TOKEN_TTL);

    // Optionally rotate refresh token
    const newRefreshToken = await createJWT({
      sub: claims.sub,
      orgId: claims.orgId,
      role: claims.role,
      email: claims.email,
      name: claims.name,
      scopes: claims.scopes,
      type: "refresh",
    }, REFRESH_TOKEN_TTL);

    // Revoke old refresh token
    await this.db.prepare("UPDATE oauth_refresh_tokens SET revoked = 1 WHERE token = ?").bind(refreshToken).run();

    // Store new refresh token
    await this.db.prepare(`
      INSERT INTO oauth_refresh_tokens (token, client_id, user_id, org_id, role, email, name, scopes, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      newRefreshToken,
      clientId,
      claims.sub,
      claims.orgId,
      claims.role,
      claims.email,
      claims.name,
      JSON.stringify(claims.scopes),
      Date.now() + REFRESH_TOKEN_TTL * 1000
    ).run();

    return new Response(JSON.stringify({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL,
      refresh_token: newRefreshToken,
      scope: (claims.scopes as string[]).join(" "),
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  /**
   * Validate access token and return claims
   */
  async validateAccessToken(token: string): Promise<Record<string, unknown> | null> {
    const claims = await verifyJWT(token);
    if (!claims) return null;
    if (claims.type !== "access") return null;
    return claims;
  }

  /**
   * Get active member for user
   */
  async getActiveMember(userId: string): Promise<{ organizationId: string; role: string } | null> {
    const row = await this.db.prepare(`
      SELECT m.organization_id, m.role
      FROM member m
      WHERE m.user_id = ?
      ORDER BY m.created_at ASC
      LIMIT 1
    `).bind(userId).first();

    if (!row) return null;

    return {
      organizationId: row.organization_id as string,
      role: row.role as string,
    };
  }

  /**
   * Ensure OAuth client exists (auto-register for development)
   */
  private async ensureClient(clientId: string, redirectUri: string): Promise<void> {
    const existing = await this.db.prepare("SELECT client_id FROM oauth_clients WHERE client_id = ?").bind(clientId).first();
    if (!existing) {
      await this.db.prepare(`
        INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at)
        VALUES (?, ?, ?, ?)
      `).bind(clientId, `MCP Client ${clientId.slice(0, 8)}`, JSON.stringify([redirectUri]), Date.now()).run();
    }
  }

  private showConsentPage(request: Request, params: any): Response {
    const html = `
<!DOCTYPE html>
<html>
<head>
  <title>Authorize Application</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 2rem auto; padding: 1rem; }
    .container { background: white; border-radius: 8px; padding: 2rem; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
    h1 { color: #1a1a2e; margin-bottom: 0.5rem; }
    .client { color: #666; margin-bottom: 2rem; }
    .scopes { background: #f5f5f5; padding: 1rem; border-radius: 4px; margin-bottom: 1.5rem; }
    .scope { display: inline-block; background: #e0e7ff; color: #3730a3; padding: 0.25rem 0.75rem; border-radius: 999px; font-size: 0.875rem; margin: 0.25rem; }
    .btn-group { display: flex; gap: 1rem; }
    button { padding: 0.75rem 1.5rem; border-radius: 6px; font-size: 1rem; cursor: pointer; border: none; }
    .btn-allow { background: #2563eb; color: white; }
    .btn-deny { background: #ef4444; color: white; }
    .user-info { background: #f0fdf4; border: 1px solid #bbf7d0; padding: 1rem; border-radius: 6px; margin-bottom: 1.5rem; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Authorize Application</h1>
    <div class="client">
      <strong>Client:</strong> ${params.clientId}<br>
      <strong>Redirect URI:</strong> ${params.redirectUri}
    </div>
    <div class="user-info">
      <strong>Signed in as:</strong> ${params.user.name} (${params.user.email})<br>
      <strong>Organization:</strong> ${params.user.orgId} (${params.user.role})
    </div>
    <div class="scopes">
      <strong>Requested scopes:</strong>
      ${params.scope.split(" ").map((s: string) => `<span class="scope">${s}</span>`).join("")}
    </div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="${params.clientId}">
      <input type="hidden" name="redirect_uri" value="${params.redirectUri}">
      <input type="hidden" name="scope" value="${params.scope}">
      <input type="hidden" name="state" value="${params.state || ""}">
      <input type="hidden" name="code_challenge" value="${params.codeChallenge || ""}">
      <input type="hidden" name="code_challenge_method" value="${params.codeChallengeMethod || ""}">
      <input type="hidden" name="access_token" value="${params.accessToken || ""}">
      <div class="btn-group">
        <button type="submit" name="action" value="allow" class="btn-allow">Allow</button>
        <button type="submit" name="action" value="deny" class="btn-deny">Deny</button>
      </div>
    </form>
  </div>
</body>
</html>
    `;
    return new Response(html, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  private errorResponse(redirectUri: string | null, error: string, description: string, state: string | null): Response {
    if (redirectUri) {
      const url = new URL(redirectUri);
      url.searchParams.set("error", error);
      url.searchParams.set("error_description", description);
      if (state) url.searchParams.set("state", state);
      return Response.redirect(url.toString(), 302);
    }
    return new Response(JSON.stringify({ error, error_description: description }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  private tokenError(error: string, description: string): Response {
    return new Response(JSON.stringify({ error, error_description: description }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
}

/**
 * Create the OAuth 2.1 provider
 */
export function createOAuthProvider(db: D1Database, baseUrl: string): OAuth21Provider {
  return new OAuth21Provider(db, baseUrl);
}

/**
 * Handle OAuth routes in the main fetch handler
 */
export async function handleOAuthRoutes(request: Request, oauth: OAuth21Provider): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  // Protected Resource Metadata
  if (path === "/.well-known/oauth-protected-resource" && request.method === "GET") {
    return new Response(JSON.stringify(oauth.getProtectedResourceMetadata(), null, 2), {
      headers: { "content-type": "application/json" },
    });
  }

  // Authorization Server Metadata
  if (path === "/.well-known/oauth-authorization-server" && request.method === "GET") {
    return new Response(JSON.stringify(oauth.getAuthorizationServerMetadata(), null, 2), {
      headers: { "content-type": "application/json" },
    });
  }

  // JWKS
  if (path === "/.well-known/jwks.json" && request.method === "GET") {
    return new Response(JSON.stringify(await oauth.getJWKS(), null, 2), {
      headers: { "content-type": "application/json" },
    });
  }

  // Authorization endpoint
  if (path === "/oauth/authorize") {
    if (request.method === "GET") {
      return oauth.handleAuthorize(request);
    } else if (request.method === "POST") {
      return oauth.handleAuthorizePost(request);
    }
  }

  // Token endpoint
  if (path === "/oauth/token" && request.method === "POST") {
    return oauth.handleToken(request);
  }

  // Revoke endpoint
  if (path === "/oauth/revoke" && request.method === "POST") {
    // Simplified - just return 200
    return new Response(null, { status: 200 });
  }

  // Introspect endpoint
  if (path === "/oauth/introspect" && request.method === "POST") {
    const formData = await request.formData();
    const token = formData.get("token") as string;

    if (!token) {
      return new Response(JSON.stringify({ active: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const oauthProvider = createOAuthProvider(
      (globalThis as any).env?.AUTH_DB || (globalThis as any).AUTH_DB,
      `https://learn-mcp-step-04.mymcpone.workers.dev`
    );
    const claims = await oauthProvider.validateAccessToken(token);
    if (!claims) {
      return new Response(JSON.stringify({ active: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify({
      active: true,
      scope: (claims.scopes as string[]).join(" "),
      client_id: "mcp-client",
      username: claims.email,
      sub: claims.sub,
      org_id: claims.orgId,
      role: claims.role,
      exp: claims.exp,
      iat: claims.iat,
      token_type: claims.type,
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  // Login page - accepts credentials via form, returns access token in URL fragment
  if (path === "/oauth/login" && request.method === "GET") {
    const url = new URL(request.url);
    const params = url.searchParams;
    const clientId = params.get("client_id") || "";
    const redirectUri = params.get("redirect_uri") || "";
    const scope = params.get("scope") || "read";
    const state = params.get("state") || "";
    const codeChallenge = params.get("code_challenge") || "";
    const codeChallengeMethod = params.get("code_challenge_method") || "";

    const html = `
<!DOCTYPE html>
<html>
<head>
  <title>Sign In</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 400px; margin: 2rem auto; padding: 1rem; }
    .container { background: white; border-radius: 8px; padding: 2rem; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
    h1 { color: #1a1a2e; margin-bottom: 1.5rem; }
    .form-group { margin-bottom: 1rem; }
    label { display: block; margin-bottom: 0.5rem; font-weight: 500; }
    input { width: 100%; padding: 0.75rem; border: 1px solid #ddd; border-radius: 6px; font-size: 1rem; box-sizing: border-box; }
    button { width: 100%; padding: 0.75rem; background: #2563eb; color: white; border: none; border-radius: 6px; font-size: 1rem; cursor: pointer; margin-top: 1rem; }
    .note { font-size: 0.875rem; color: #666; margin-top: 1rem; text-align: center; }
    .error { color: #ef4444; margin-bottom: 1rem; text-align: center; }
    .success { color: #22c55e; margin-bottom: 1rem; text-align: center; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Sign In to Authorize</h1>
    <div id="error" class="error" style="display:none;"></div>
    <div id="success" class="success" style="display:none;"></div>
    <form id="loginForm">
      <div class="form-group">
        <label for="email">Email</label>
        <input type="email" id="email" name="email" required autocomplete="email">
      </div>
      <div class="form-group">
        <label for="password">Password</label>
        <input type="password" id="password" name="password" required autocomplete="current-password">
      </div>
      <button type="submit">Sign In</button>
    </form>
    <p class="note">After signing in, you'll be redirected back to complete authorization.</p>
    <script>
      document.getElementById('loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('email').value;
        const password = document.getElementById('password').value;
        const errorDiv = document.getElementById('error');
        const successDiv = document.getElementById('success');
        errorDiv.style.display = 'none';
        successDiv.style.display = 'none';
        
        try {
          const response = await fetch(window.location.origin + '/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sign_in', arguments: { email, password } } })
          });
          
          const text = await response.text();
          const dataLine = text.split('\\n').find(l => l.startsWith('data: '));
          if (!dataLine) {
            errorDiv.textContent = 'Invalid response from server';
            errorDiv.style.display = 'block';
            return;
          }
          
          const result = JSON.parse(dataLine.slice(6));
          if (result.error) {
            errorDiv.textContent = result.error.message;
            errorDiv.style.display = 'block';
            return;
          }
          
          if (result.result?.error) {
            errorDiv.textContent = result.result.content?.[0]?.text || 'Sign in failed';
            errorDiv.style.display = 'block';
            return;
          }
          
          const accessToken = result.result.structuredContent?.accessToken;
          if (!accessToken) {
            errorDiv.textContent = 'No access token received';
            errorDiv.style.display = 'block';
            return;
          }
          
          successDiv.textContent = 'Sign in successful! Redirecting...';
          successDiv.style.display = 'block';
          
          // Redirect back to authorize endpoint with access token in fragment
          const urlParams = new URLSearchParams(window.location.search);
          const redirectUrl = new URL(window.location.origin + '/oauth/authorize');
          urlParams.forEach((value, key) => {
            if (key !== 'access_token') redirectUrl.searchParams.set(key, value);
          });
          redirectUrl.hash = 'access_token=' + encodeURIComponent(accessToken) + '&token_type=Bearer&expires_in=604800';
          window.location.href = redirectUrl.toString();
        } catch (error) {
          errorDiv.textContent = 'Network error: ' + error.message;
          errorDiv.style.display = 'block';
        }
      });
    </script>
  </div>
</body>
</html>
    `;
    return new Response(html, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  return null;
}

/**
 * Create a 401 response with proper WWW-Authenticate header
 */
export function createUnauthorizedResponse(baseUrl: string, error: string = "invalid_token", description: string = "Invalid or missing access token"): Response {
  return new Response(JSON.stringify({ error, error_description: description }), {
    status: 401,
    headers: {
      "content-type": "application/json",
      "WWW-Authenticate": `Bearer realm="${baseUrl}", error="${error}", error_description="${description}"`,
    },
  });
}
