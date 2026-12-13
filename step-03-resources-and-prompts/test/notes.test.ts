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

async function readResource(uri: string): Promise<any> {
  const message = await rpc("resources/read", { uri });
  expect(message.error).toBeUndefined();
  return message.result;
}

async function getPrompt(name: string, args: Record<string, unknown>): Promise<any> {
  const message = await rpc("prompts/get", { name, arguments: args });
  expect(message.error).toBeUndefined();
  return message.result;
}

describe("the notes tools, resources and prompts", () => {
  it("advertises 4 tools, 2 resources (1 static + 1 template), 1 prompt", async () => {
    const tools = (await rpc("tools/list", {})).result.tools.map((t: { name: string }) => t.name).sort();
    expect(tools).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);

    // resources/list returns static resources (with uri)
    const staticResources = (await rpc("resources/list", {})).result.resources
      .map((r: { uri: string }) => r.uri)
      .sort();
    expect(staticResources).toEqual(["notes://list"]);

    // resources/templates/list returns template resources (with uriTemplate)
    const templateResources = (await rpc("resources/templates/list", {})).result.resourceTemplates
      .map((r: { uriTemplate: string }) => r.uriTemplate)
      .sort();
    expect(templateResources).toEqual(["note://{id}"]);

    const prompts = (await rpc("prompts/list", {})).result.prompts.map((p: { name: string }) => p.name).sort();
    expect(prompts).toEqual(["summarize_notes"]);
  });

  it("CRUD via tools works", async () => {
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

    const removed = await callTool("delete_note", { id });
    expect(removed.structuredContent.deleted).toBe(true);

    const missing = await callTool("get_note", { id });
    expect(missing.isError).toBe(true);
  });

  it("reads a note as a resource", async () => {
    const created = await callTool("create_note", {
      title: "Resource test",
      text: "This note should be readable via note://{id}",
      tags: ["resource-test"],
    });
    const id: string = created.structuredContent.id;

    const resource = await readResource(`note://${id}`);
    expect(resource.contents[0].text).toContain("Resource test");
    expect(resource.contents[0].text).toContain("This note should be readable");
    expect(resource.contents[0].uri).toBe(`note://${id}`);

    await callTool("delete_note", { id });
  });

  it("reads notes list as a resource", async () => {
    const tag = `list-res-${Date.now()}`;
    await callTool("create_note", { title: "Note A", text: "First", tags: [tag] });
    await callTool("create_note", { title: "Note B", text: "Second", tags: [tag] });

    const resource = await readResource("notes://list");
    expect(resource.contents[0].text).toContain("Note A");
    expect(resource.contents[0].text).toContain("Note B");

    // cleanup
    const listed = await callTool("list_notes", { tag, limit: 50 });
    for (const note of listed.structuredContent.notes) {
      await callTool("delete_note", { id: note.id });
    }
  });

  it("gets the summarize_notes prompt", async () => {
    const tag = `prompt-test-${Date.now()}`;
    await callTool("create_note", { title: "Prompt note", text: "Summarize me please", tags: [tag] });

    const prompt = await getPrompt("summarize_notes", { tag });
    expect(prompt.messages.length).toBe(2);
    expect(prompt.messages[0].role).toBe("user");
    expect(prompt.messages[1].role).toBe("assistant");
    expect(prompt.messages[1].content.text).toContain("Prompt note");
    expect(prompt.messages[1].content.text).toContain("Summarize me please");

    // cleanup
    const listed = await callTool("list_notes", { tag, limit: 50 });
    for (const note of listed.structuredContent.notes) {
      await callTool("delete_note", { id: note.id });
    }
  });

  it("filters by tag in tools, resources and prompt", async () => {
    const tag = `tag-${Date.now()}`;
    await callTool("create_note", { title: "Tagged", text: "Has the tag", tags: [tag] });
    await callTool("create_note", { title: "Untagged", text: "No tag here" });

    const filtered = await callTool("list_notes", { tag });
    expect(filtered.structuredContent.total).toBe(1);
    expect(filtered.structuredContent.notes[0].title).toBe("Tagged");

    const resource = await readResource("notes://list");
    // notes://list returns all notes; the prompt filters internally
    const prompt = await getPrompt("summarize_notes", { tag });
    expect(prompt.messages[1].content.text).toContain("Tagged");
    expect(prompt.messages[1].content.text).not.toContain("Untagged");

    // cleanup
    await callTool("delete_note", { id: filtered.structuredContent.notes[0].id });
    const other = await callTool("list_notes", { limit: 50 });
    for (const note of other.structuredContent.notes) {
      if (note.title === "Untagged") await callTool("delete_note", { id: note.id });
    }
  });

  it("keeps 10 concurrent create calls independent (no cross-talk)", async () => {
    const tag = `parallel-${Date.now()}`;
    const titles = Array.from({ length: 10 }, (_, i) => `Parallel note ${i}`);

    const created = await Promise.all(
      titles.map((title) => callTool("create_note", { title, text: title, tags: [tag] })),
    );
    const ids: string[] = created.map((result) => result.structuredContent.id);
    expect(new Set(ids).size).toBe(10);

    const listed = await callTool("list_notes", { tag, limit: 50 });
    expect(listed.structuredContent.total).toBe(10);

    const reads = await Promise.all(ids.map((id) => callTool("get_note", { id })));
    const readTitles = reads.map((result) => result.structuredContent.title).sort();
    expect(readTitles).toEqual([...titles].sort());

    await Promise.all(ids.map((id) => callTool("delete_note", { id })));
  });
});
