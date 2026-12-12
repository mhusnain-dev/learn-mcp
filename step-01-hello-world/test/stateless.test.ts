import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Distinct words, none a substring of another, so a leaked name cannot pass
// by accident (for example "User1" would match "User10").
const NAMES = [
  "alpha",
  "bravo",
  "charlie",
  "delta",
  "echo",
  "foxtrot",
  "golf",
  "hotel",
  "india",
  "juliet",
  "kilo",
  "lima",
  "mike",
  "november",
  "oscar",
  "papa",
  "quebec",
  "romeo",
  "sierra",
  "tango",
];

function callGreet(name: string, id: number): Promise<Response> {
  return SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
}

describe("the server keeps no state between requests", () => {
  it("answers 20 concurrent greet calls with each caller's own name", async () => {
    const responses = await Promise.all(NAMES.map((name, i) => callGreet(name, i + 1)));
    expect(responses.every((response) => response.ok)).toBe(true);

    const bodies = await Promise.all(responses.map((response) => response.text()));

    bodies.forEach((body, i) => {
      // The caller's own name is echoed back.
      expect(body).toContain(NAMES[i]);
      // No other caller's name appears in this response.
      NAMES.forEach((other) => {
        if (other !== NAMES[i]) expect(body).not.toContain(other);
      });
    });
  });
});
