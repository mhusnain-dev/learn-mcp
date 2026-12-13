import { env } from "cloudflare:workers";
import { createHash, randomBytes } from "crypto";

/**
 * Minimal auth implementation using D1 directly with JWT access tokens.
 * Supports both cookie-based sessions (for browser) and Bearer tokens (for MCP clients).
 */

const SESSION_COOKIE_NAME = "auth_session";
const SESSION_TTL = 60 * 60 * 24 * 30; // 30 days
const JWT_TTL = 60 * 60 * 24 * 7; // 7 days for access tokens

// JWT secret (in production, use a proper secret from env)
const JWT_SECRET = "mcp-hackathon-jwt-secret-change-in-production";

interface User {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  emailVerified: boolean;
  createdAt: number;
  updatedAt: number;
}

interface Session {
  id: string;
  userId: string;
  token: string; // session token stored in DB
  expiresAt: number;
  createdAt: number;
}

interface Organization {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  metadata: string | null;
  createdAt: number;
}

interface Member {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  createdAt: number;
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
  const claims = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds,
  };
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

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const hash = createHash("sha256")
    .update(password + salt)
    .digest("hex");
  return `${salt}:${hash}`;
}

async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [salt, hash] = storedHash.split(":");
  const computedHash = createHash("sha256")
    .update(password + salt)
    .digest("hex");
  return hash === computedHash;
}

function base64urlDecode(str: string): string {
  const pad = str.length % 4;
  const padded = str + (pad === 0 ? "" : "=".repeat(4 - pad));
  return atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
}

export class SimpleAuth {
  private db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async signUp(email: string, password: string, name: string): Promise<{ user: User; sessionId: string; accessToken: string; setCookie: string }> {
    const existing = await this.db.prepare("SELECT id FROM user WHERE email = ?").bind(email).first();
    if (existing) {
      throw new Error("EMAIL_EXISTS: An account with this email already exists");
    }

    const userId = generateId();
    const now = Date.now();
    const passwordHash = await hashPassword(password);

    await this.db.prepare(`
      INSERT INTO user (id, email, name, password_hash, email_verified, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?)
    `).bind(userId, email, name, passwordHash, now, now).run();

    // Create personal organization for the user
    const orgId = generateId();
    const orgSlug = `${name.toLowerCase().replace(/\s+/g, "-")}-${userId.slice(0, 8)}`;
    await this.db.prepare(`
      INSERT INTO organization (id, name, slug, logo, metadata, created_at)
      VALUES (?, ?, ?, '', '', ?)
    `).bind(orgId, `${name}'s Organization`, orgSlug, now).run();

    // Add user as owner of their organization
    const memberId = generateId();
    await this.db.prepare(`
      INSERT INTO member (id, organization_id, user_id, role, created_at)
      VALUES (?, ?, ?, 'owner', ?)
    `).bind(memberId, orgId, userId, now).run();

    // Create session
    const sessionId = generateId();
    const sessionToken = generateId();
    await this.db.prepare(`
      INSERT INTO session (id, user_id, token, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).bind(sessionId, userId, sessionToken, now + SESSION_TTL * 1000, now).run();

    // Create JWT access token
    const accessToken = await createJWT({
      sub: userId,
      orgId,
      role: "owner",
      email,
      name,
      type: "access",
    }, JWT_TTL);

    const user: User = {
      id: userId,
      email,
      name,
      passwordHash,
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
    };

    const cookie = `${SESSION_COOKIE_NAME}=${sessionId}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL}`;

    return { user, sessionId, accessToken, setCookie: cookie };
  }

  async signIn(email: string, password: string): Promise<{ user: User; sessionId: string; accessToken: string; setCookie: string }> {
    const row = await this.db.prepare("SELECT * FROM user WHERE email = ?").bind(email).first();
    if (!row) {
      throw new Error("INVALID_CREDENTIALS: Invalid email or password");
    }

    const valid = await verifyPassword(password, row.password_hash as string);
    if (!valid) {
      throw new Error("INVALID_CREDENTIALS: Invalid email or password");
    }

    // Get user's organization
    const member = await this.db.prepare(`
      SELECT m.organization_id, m.role
      FROM member m
      WHERE m.user_id = ?
      ORDER BY m.created_at ASC
      LIMIT 1
    `).bind(row.id).first();

    const orgId = member?.organization_id as string || "";
    const role = member?.role as string || "member";

    // Create new session
    const sessionId = generateId();
    const sessionToken = generateId();
    const now = Date.now();
    await this.db.prepare(`
      INSERT INTO session (id, user_id, token, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).bind(sessionId, row.id, sessionToken, now + SESSION_TTL * 1000, now).run();

    // Create JWT access token
    const accessToken = await createJWT({
      sub: row.id,
      orgId,
      role,
      email: row.email,
      name: row.name,
      type: "access",
    }, JWT_TTL);

    const user: User = {
      id: row.id as string,
      email: row.email as string,
      name: row.name as string,
      passwordHash: row.password_hash as string,
      emailVerified: (row.email_verified as number) === 1,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    };

    const cookie = `${SESSION_COOKIE_NAME}=${sessionId}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL}`;

    return { user, sessionId, accessToken, setCookie: cookie };
  }

  async getSession(sessionId: string): Promise<{ user: User; session: Session } | null> {
    const sessionRow = await this.db.prepare(`
      SELECT s.*, u.email, u.name, u.password_hash, u.email_verified, u.created_at as user_created_at, u.updated_at as user_updated_at
      FROM session s
      JOIN user u ON s.user_id = u.id
      WHERE s.id = ? AND s.expires_at > ?
    `).bind(sessionId, Date.now()).first();

    if (!sessionRow) return null;

    const user: User = {
      id: sessionRow.user_id as string,
      email: sessionRow.email as string,
      name: sessionRow.name as string,
      passwordHash: sessionRow.password_hash as string,
      emailVerified: (sessionRow.email_verified as number) === 1,
      createdAt: sessionRow.user_created_at as number,
      updatedAt: sessionRow.user_updated_at as number,
    };

    const session: Session = {
      id: sessionRow.id as string,
      userId: sessionRow.user_id as string,
      token: sessionRow.token as string,
      expiresAt: sessionRow.expires_at as number,
      createdAt: sessionRow.created_at as number,
    };

    return { user, session };
  }

  async validateAccessToken(token: string): Promise<{ userId: string; orgId: string; role: string; email: string; name: string } | null> {
    const claims = await verifyJWT(token);
    if (!claims) return null;
    if (claims.type !== "access") return null;
    return {
      userId: claims.sub as string,
      orgId: claims.orgId as string,
      role: claims.role as string,
      email: claims.email as string,
      name: claims.name as string,
    };
  }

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

  async listMembers(organizationId: string): Promise<Array<{ id: string; organizationId: string; role: string; createdAt: Date; userId: string; user: { id: string; email: string; name: string } }>> {
    const rows = await this.db.prepare(`
      SELECT m.id, m.organization_id, m.role, m.created_at, m.user_id,
             u.id as user_id, u.email, u.name
      FROM member m
      JOIN user u ON m.user_id = u.id
      WHERE m.organization_id = ?
      ORDER BY m.created_at ASC
    `).bind(organizationId).all();

    return (rows.results || []).map(r => ({
      id: r.id as string,
      organizationId: r.organization_id as string,
      role: r.role as string,
      createdAt: new Date(r.created_at as number),
      userId: r.user_id as string,
      user: {
        id: r.user_id as string,
        email: r.email as string,
        name: r.name as string,
      },
    }));
  }

  async signOut(sessionId: string): Promise<void> {
    await this.db.prepare("DELETE FROM session WHERE id = ?").bind(sessionId).run();
  }

  // Cookie helpers - return cookie string instead of setting on response
  getSessionCookie(request: Request): string | null {
    const cookieHeader = request.headers.get("Cookie");
    if (!cookieHeader) return null;
    const cookies = cookieHeader.split(";").map(c => c.trim());
    const sessionCookie = cookies.find(c => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    return sessionCookie ? sessionCookie.slice(SESSION_COOKIE_NAME.length + 1) : null;
  }

  getBearerToken(request: Request): string | null {
    const authHeader = request.headers.get("Authorization");
    if (!authHeader) return null;
    const parts = authHeader.split(" ");
    if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer") return null;
    return parts[1];
  }

  createSessionCookie(sessionId: string): string {
    return `${SESSION_COOKIE_NAME}=${sessionId}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL}`;
  }

  createClearCookie(): string {
    return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  }
}
