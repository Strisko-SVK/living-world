import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ids } from "../context/context.test-fixture.js";
import { ARCHIVE_PROMPT_VERSION } from "../response/contracts.js";
import { createNpcResponseOrchestrator } from "../response/orchestrator.js";
import {
  responseFixture,
  responseSuccess,
} from "../response/response.test-fixture.js";
import { archiveAdapter } from "./archive.js";

const route = {
  world_id: ids.world,
  npc_id: ids.npc,
  guild_id: "10",
  scene_id: ids.scene,
  channel_id: "20",
  thread_id: "30",
};
const content = "Harbor reopened at dawn";
const pin = {
  channel_id: "40",
  message_id: "50",
  visibility: "scene_public" as const,
  sha256: createHash("sha256").update(content).digest("hex"),
};
const source = {
  ...pin,
  content,
  created_at: "2026-01-01T00:00:00+00:00",
  kind: "discord_parent_message" as const,
  author_id: "60",
  source_url: "https://discord.com/channels/10/40/50",
};
const signal = new AbortController().signal;
const body = { version: "archive-npc-v1", route, sources: [source] };
function result(value: unknown) {
  const text = JSON.stringify(value);
  return new Response(text, {
    headers: {
      "Content-Length": String(Buffer.byteLength(text)),
      "Content-Type": "application/json",
    },
  });
}
const env: NodeJS.ProcessEnv = {
  LW_ARCHIVE_ENABLED: "1",
  LW_ARCHIVE_TOKEN: "a".repeat(40),
};
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "archive-"));
  env.LW_ARCHIVE_POLICY_FILE = join(dir, "policy.json");
  await writeFile(
    env.LW_ARCHIVE_POLICY_FILE,
    JSON.stringify([{ ...route, sources: [pin] }]),
  );
});
afterEach(async () => {
  await rm(dir, { recursive: true });
});

it("never calls the service for disabled, unapproved or revoked scopes", async () => {
  const http = vi.fn<typeof fetch>();
  const off = archiveAdapter({}, http);
  expect(await off.retrieve(route, "Harbor", signal)).toEqual([]);
  const adapter = archiveAdapter(env, http);
  for (const changed of [
    { world_id: ids.foreign },
    { npc_id: ids.otherNpc },
    { guild_id: "11" },
    { thread_id: null },
    { channel_id: "100" },
    { scene_id: ids.otherScene },
  ]) {
    expect(
      await adapter.retrieve({ ...route, ...changed }, "Harbor", signal),
    ).toEqual([]);
  }
  await writeFile(env.LW_ARCHIVE_POLICY_FILE!, "[]");
  expect(await adapter.retrieve(route, "Harbor", signal)).toEqual([]);
  expect(http).not.toHaveBeenCalled();
});
it("fails closed on a malformed, expanded or substituted source", async () => {
  for (const bad of [
    { ...body, route: { ...route, npc_id: ids.otherNpc } },
    { ...body, version: "other" },
    ...[
      { channel_id: "41" },
      { content: "SECRET" },
      { visibility: "private" },
      { message_id: "51" },
      { source_url: "https://example.test/" },
      { thread_id: "123" },
      { kind: "webhook" },
    ].map((update) => ({ ...body, sources: [{ ...source, ...update }] })),
    { ...body, sources: [source, source] },
  ]) {
    const adapter = archiveAdapter(env, async () => result(bad));
    expect(await adapter.retrieve(route, "Harbor", signal)).toEqual([]);
  }
});
it("has bounded cancellation and no stale fallback", async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(result(body))
    .mockImplementationOnce(
      (_url, options) =>
        new Promise((_, reject) =>
          options?.signal?.addEventListener("abort", () =>
            reject(Error("timeout")),
          ),
        ),
    )
    .mockResolvedValueOnce(new Response("", { status: 503 }));
  const adapter = archiveAdapter(
    { ...env, LW_ARCHIVE_TIMEOUT_MS: "100" },
    http,
  );
  expect(await adapter.retrieve(route, "Harbor", signal)).toEqual([source]);
  expect(await adapter.retrieve(route, "Harbor", signal)).toEqual([]);
  expect(await adapter.retrieve(route, "Harbor", signal)).toEqual([]);
  expect(http).toHaveBeenCalledTimes(3);
  expect(http.mock.calls[0][1]?.redirect).toBe("error");
});
it.each([true, false])(
  "isolates historical evidence at the provider boundary (experimental %s)",
  async (experimentalPrompt) => {
    const fx = await responseFixture();
    fx.setCurrent({
      discordNativeSource: true,
      sourceProvider: "discord",
      sourceGuildId: "10",
      sourceChannelId: "20",
      sourceThreadId: "30",
    });
    const http = vi.fn<typeof fetch>().mockResolvedValueOnce(result(body));
    const archive = {
      route,
      sources: await archiveAdapter(env, http).retrieve(
        route,
        "Harbor",
        signal,
      ),
    };
    const ask = createNpcResponseOrchestrator(fx.deps);
    const dialogue = {
      natural: true,
      experimentalPrompt,
      request: "When did the harbor reopen?",
      history: [],
      archive,
    };
    const wrong = { ...archive, route: { ...route, npc_id: ids.otherNpc } };
    expect(
      await ask(ids.world, ids.npc, ids.interaction, {
        dialogue: { ...dialogue, archive: wrong },
      }),
    ).toMatchObject({ error: "visibility_blocked" });
    expect(fx.deps.generate).not.toHaveBeenCalled();
    vi.mocked(fx.deps.generate).mockImplementation(async (req) => {
      const prompt = req.messages[0].content;
      expect(prompt).toContain(content);
      expect(prompt).not.toContain("discord.com");
      expect(prompt).not.toContain(pin.sha256);
      return responseSuccess('{"speech":"The harbor reopened at dawn."}');
    });
    const response = await ask(ids.world, ids.npc, ids.interaction, {
      dialogue,
    });
    expect(response).toMatchObject({
      ok: true,
      status: "responded",
      promptVersion: ARCHIVE_PROMPT_VERSION,
    });
    expect(fx.current.responseText).toBe("The harbor reopened at dawn.");
    expect(vi.mocked(fx.deps.store.claim).mock.calls[0][3]).toBe(
      ARCHIVE_PROMPT_VERSION,
    );
  },
);
it("withholds a locally restricted statement even if the source is approved", async () => {
  const fx = await responseFixture();
  fx.setCurrent({
    discordNativeSource: true,
    sourceProvider: "discord",
    sourceGuildId: "10",
    sourceChannelId: "20",
    sourceThreadId: "30",
  });
  await createNpcResponseOrchestrator(fx.deps)(
    ids.world,
    ids.npc,
    ids.interaction,
    {
      dialogue: {
        request: "Harbor",
        history: [],
        natural: true,
        archive: { route, sources: [source] },
        excludedText: ["reopened at dawn"],
      },
    },
  );
  expect(
    vi.mocked(fx.deps.generate).mock.calls[0][0].messages[0].content,
  ).not.toContain(content);
});
