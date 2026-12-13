import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

let requestId = 0;

async function rpc(method: string, params: unknown): Promise<any> {
  requestId += 1;
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
  });
  expect(response.ok).toBe(true);
  const body = await response.text();
  const dataLine = body.split("\n").find((line) => line.startsWith("data: "));
  expect(dataLine).toBeDefined();
  return JSON.parse(dataLine!.slice("data: ".length));
}

async function callTool(name: string, args: Record<string, unknown>): Promise<any> {
  const message = await rpc("tools/call", { name, arguments: args });
  expect(message.error).toBeUndefined();
  return message.result;
}

describe("the notes tools", () => {
  it("advertises exactly the four notes tools", async () => {
    const message = await rpc("tools/list", {});
    const names = message.result.tools.map((tool: { name: string }) => tool.name);
    expect(names.sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
  });

  it("creates, lists, reads and deletes one note", async () => {
    const created = await callTool("create_note", {
      title: "Karachi Foods",
      text: "Called Ali at Karachi Foods, wants a price list on Friday.",
      tags: ["sales", "follow-up"],
    });
    const id: string = created.structuredContent.id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    const listed = await callTool("list_notes", { limit: 50 });
    expect(listed.structuredContent.notes.some((note: { id: string }) => note.id === id)).toBe(true);

    const read = await callTool("get_note", { id });
    expect(read.structuredContent.title).toBe("Karachi Foods");
    expect(read.structuredContent.text).toContain("price list");

    const removed = await callTool("delete_note", { id });
    expect(removed.structuredContent.deleted).toBe(true);

    const missing = await callTool("get_note", { id });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain(id);
  });

  it("filters notes by tag", async () => {
    const tag = `tag-${Date.now()}`;
    const withTag = await callTool("create_note", {
      title: "Tagged note",
      text: "Should match the tag filter.",
      tags: [tag],
    });
    const other = await callTool("create_note", {
      title: "Untagged note",
      text: "Should not match the tag filter.",
    });

    const filtered = await callTool("list_notes", { tag });
    expect(filtered.structuredContent.notes.map((n: { id: string }) => n.id)).toEqual([
      withTag.structuredContent.id,
    ]);
    expect(filtered.structuredContent.total).toBe(1);

    await callTool("delete_note", { id: withTag.structuredContent.id });
    await callTool("delete_note", { id: other.structuredContent.id });
  });

  it("returns a recoverable error for an unknown note", async () => {
    const missing = await callTool("get_note", { id: "does-not-exist" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain("list_notes");

    const removed = await callTool("delete_note", { id: "does-not-exist" });
    expect(removed.isError).toBe(true);
    expect(removed.content[0].text).toContain("nothing was deleted");
  });

  it("keeps 10 concurrent create calls independent", async () => {
    const tag = `parallel-${Date.now()}`;
    const titles = Array.from({ length: 10 }, (_, i) => `Parallel note ${i}`);

    const created = await Promise.all(
      titles.map((title) => callTool("create_note", { title, text: title, tags: [tag] })),
    );
    const ids: string[] = created.map((result) => result.structuredContent.id);
    expect(new Set(ids).size).toBe(10);

    const listed = await callTool("list_notes", { tag, limit: 50 });
    expect(listed.structuredContent.total).toBe(10);

    // Each note must still hold its own title: no cross-talk between requests.
    const reads = await Promise.all(ids.map((id) => callTool("get_note", { id })));
    const readTitles = reads.map((result) => result.structuredContent.title).sort();
    expect(readTitles).toEqual([...titles].sort());

    await Promise.all(ids.map((id) => callTool("delete_note", { id })));
  });
});
