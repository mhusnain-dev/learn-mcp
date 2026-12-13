import { beforeAll } from "vitest";

/**
 * Test setup - apply migrations to test database
 */
beforeAll(async () => {
  // The env is available globally in the test environment
  const AUTH_DB = (globalThis as any).env?.AUTH_DB;
  if (!AUTH_DB) {
    console.log("No AUTH_DB in global env, skipping setup");
    return;
  }

  try {
    // Check if user table exists
    const result = await AUTH_DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user'").first();
    if (!result) {
      console.log("Applying migrations to test database...");
      
      // Migration 0001 - Core tables
      await AUTH_DB.exec(`
        CREATE TABLE IF NOT EXISTS "user" (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            email_verified INTEGER NOT NULL DEFAULT 0,
            image TEXT,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS session (
            id TEXT PRIMARY KEY NOT NULL,
            expires_at INTEGER NOT NULL,
            token TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            ip_address TEXT,
            user_agent TEXT,
            user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS account (
            id TEXT PRIMARY KEY NOT NULL,
            account_id TEXT NOT NULL,
            provider_id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
            access_token TEXT,
            refresh_token TEXT,
            id_token TEXT,
            access_token_expires_at INTEGER,
            refresh_token_expires_at INTEGER,
            scope TEXT,
            password TEXT,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS verification (
            id TEXT PRIMARY KEY NOT NULL,
            identifier TEXT NOT NULL,
            value TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS organization (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            slug TEXT NOT NULL UNIQUE,
            logo TEXT,
            metadata TEXT,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS member (
            id TEXT PRIMARY KEY NOT NULL,
            organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
            role TEXT NOT NULL DEFAULT 'member',
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            UNIQUE(organization_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS invitation (
            id TEXT PRIMARY KEY NOT NULL,
            organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
            email TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member',
            status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'canceled')),
            team_id TEXT,
            inviter_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS team (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS team_member (
            id TEXT PRIMARY KEY NOT NULL,
            team_id TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            UNIQUE(team_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS organization_role (
            id TEXT PRIMARY KEY NOT NULL,
            organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            permission TEXT NOT NULL,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE INDEX IF NOT EXISTS idx_session_user_id ON session(user_id);
        CREATE INDEX IF NOT EXISTS idx_session_token ON session(token);
        CREATE INDEX IF NOT EXISTS idx_account_user_id ON account(user_id);
        CREATE INDEX IF NOT EXISTS idx_account_provider ON account(provider_id, account_id);
        CREATE INDEX IF NOT EXISTS idx_verification_identifier ON verification(identifier);
        CREATE INDEX IF NOT EXISTS idx_user_email ON "user"(email);
        CREATE INDEX IF NOT EXISTS idx_member_user_id ON member(user_id);
        CREATE INDEX IF NOT EXISTS idx_member_org_id ON member(organization_id);
        CREATE INDEX IF NOT EXISTS idx_invitation_org_id ON invitation(organization_id);
        CREATE INDEX IF NOT EXISTS idx_invitation_email ON invitation(email);
        CREATE INDEX IF NOT EXISTS idx_team_org_id ON team(organization_id);
        CREATE INDEX IF NOT EXISTS idx_team_member_user_id ON team_member(user_id);
        CREATE INDEX IF NOT EXISTS idx_org_role_org_id ON organization_role(organization_id);
      `);
      console.log("Migration 0001 applied");
      
      // Migration 0002
      await AUTH_DB.exec(`
        ALTER TABLE "user" ADD COLUMN password_hash TEXT NOT NULL DEFAULT '';
        CREATE INDEX IF NOT EXISTS idx_user_email ON "user"(email);
        CREATE INDEX IF NOT EXISTS idx_session_user_id ON session(user_id);
        CREATE INDEX IF NOT EXISTS idx_session_token ON session(token);
        CREATE INDEX IF NOT EXISTS idx_session_expires ON session(expires_at);
      `);
      console.log("Migration 0002 applied");
      
      // Migration 0003
      await AUTH_DB.exec(`
        CREATE TABLE IF NOT EXISTS oauth_clients (
            client_id TEXT PRIMARY KEY NOT NULL,
            client_name TEXT NOT NULL,
            client_secret_hash TEXT,
            redirect_uris TEXT NOT NULL,
            grant_types TEXT NOT NULL DEFAULT '["authorization_code", "refresh_token"]',
            response_types TEXT NOT NULL DEFAULT '["code"]',
            scopes TEXT NOT NULL DEFAULT '["read", "write"]',
            token_endpoint_auth_method TEXT NOT NULL DEFAULT 'client_secret_basic',
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS oauth_auth_codes (
            code TEXT PRIMARY KEY NOT NULL,
            client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
            redirect_uri TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
            org_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            email TEXT NOT NULL,
            name TEXT NOT NULL,
            scopes TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            pkce_challenge TEXT,
            pkce_challenge_method TEXT,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
            token TEXT PRIMARY KEY NOT NULL,
            client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
            org_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            email TEXT NOT NULL,
            name TEXT NOT NULL,
            scopes TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            revoked INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
        );
        CREATE INDEX IF NOT EXISTS idx_oauth_auth_codes_client_id ON oauth_auth_codes(client_id);
        CREATE INDEX IF NOT EXISTS idx_oauth_auth_codes_user_id ON oauth_auth_codes(user_id);
        CREATE INDEX IF NOT EXISTS idx_oauth_auth_codes_expires ON oauth_auth_codes(expires_at);
        CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_client_id ON oauth_refresh_tokens(client_id);
        CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_user_id ON oauth_refresh_tokens(user_id);
        CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_expires ON oauth_refresh_tokens(expires_at);
        CREATE INDEX IF NOT EXISTS idx_oauth_clients_client_id ON oauth_clients(client_id);
      `);
      console.log("Migration 0003 applied");
      
      // Insert test user
      await AUTH_DB.prepare(`
        INSERT OR IGNORE INTO "user" (id, email, name, password_hash, email_verified, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, ?, ?)
      `).bind(
        "ea566d1c7bf53d0a1cd1b400c0cbb762",
        "test2@example.com",
        "Test User 2",
        "salt:hash",
        Date.now(),
        Date.now()
      ).run();
      
      // Insert test organization
      await AUTH_DB.prepare(`
        INSERT OR IGNORE INTO organization (id, name, slug, logo, metadata, created_at)
        VALUES (?, ?, ?, '', '', ?)
      `).bind(
        "24eae0c3a0064ed997e23f908727ca4b",
        "Test User 2's Organization",
        "test-user-2-ea566d1c",
        Date.now()
      ).run();
      
      // Insert test member
      await AUTH_DB.prepare(`
        INSERT OR IGNORE INTO member (id, organization_id, user_id, role, created_at)
        VALUES (?, ?, ?, 'owner', ?)
      `).bind(
        "member-test",
        "24eae0c3a0064ed997e23f908727ca4b",
        "ea566d1c7bf53d0a1cd1b400c0cbb762",
        Date.now()
      ).run();
      
      console.log("Test database seeded");
    }
    console.log("Test database setup complete");
  } catch (error) {
    console.error("Test setup failed:", error);
  }
});
