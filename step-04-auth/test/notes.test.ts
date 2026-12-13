import { SELF } from "cloudflare:test";
import { describe, expect, it, beforeAll } from "vitest";

let requestId = 0;
let accessToken: string;

async function rpc(method: string, params: unknown, headers?: Record<string, string>): Promise<any> {
  requestId += 1;
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
  });
  if (!response.ok) {
    const body = await response.text();
    console.error("RPC failed:", response.status, body);
    throw new Error(`RPC failed: ${response.status}`);
  }
  const body = await response.text();
  const dataLine = body.split("\n").find((line) => line.startsWith("data: "));
  if (!dataLine) {
    console.error("No data line in response:", body);
    throw new Error("No data line");
  }
  return JSON.parse(dataLine.slice("data: ".length));
}

async function getAccessToken(): Promise<string> {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 999,
      method: "tools/call",
      params: {
        name: "sign_in",
        arguments: { email: "test2@example.com", password: "password123" },
      },
    }),
  });
  const body = await response.text();
  console.log("sign_in response:", body);
  const dataLine = body.split("\n").find((line) => line.startsWith("data: "));
  if (!dataLine) {
    throw new Error("No data line in sign_in response: " + body);
  }
  const result = JSON.parse(dataLine.slice("data: ".length));
  console.log("sign_in result:", JSON.stringify(result, null, 2));
  if (result.error) {
    throw new Error("sign_in error: " + result.error.message);
  }
  return result.result.structuredContent.accessToken;
}

describe("the notes server with auth", () => {
  beforeAll(async () => {
    accessToken = await getAccessToken();
    console.log("Got access token:", accessToken?.slice(0, 20) + "...");
  });

  it("advertises 8 tools (5 notes + 3 auth)", async () => {
    const tools = (await rpc("tools/list", {}, { Authorization: `Bearer ${accessToken}` })).result.tools.map((t: { name: string }) => t.name).sort();
    expect(tools).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_company_members",
      "list_notes",
      "sign_in",
      "sign_out",
      "sign_up",
    ]);
  });

  it("advertises 2 resources (1 static + 1 template)", async () => {
    const staticResources = (await rpc("resources/list", {}, { Authorization: `Bearer ${accessToken}` })).result.resources
      .map((r: { uri: string }) => r.uri)
      .sort();
    expect(staticResources).toEqual(["notes://list"]);

    const templateResources = (await rpc("resources/templates/list", {}, { Authorization: `Bearer ${accessToken}` })).result.resourceTemplates
      .map((r: { uriTemplate: string }) => r.uriTemplate)
      .sort();
    expect(templateResources).toEqual(["note://{id}"]);
  });

  it("advertises 1 prompt (summarize_notes)", async () => {
    const prompts = (await rpc("prompts/list", {}, { Authorization: `Bearer ${accessToken}` })).result.prompts.map((p: { name: string }) => p.name).sort();
    expect(prompts).toEqual(["summarize_notes"]);
  });

  it("rejects unauthenticated requests", async () => {
    const response = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(401);
    const body = await response.text();
    expect(body).toContain("invalid_token");
  });
});
