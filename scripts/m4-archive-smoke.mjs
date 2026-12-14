// Spawned by DAB's disposable PostgreSQL fixture. No Discord or LLM.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { archiveAdapter } from "../src/discord-npc/archive.ts";
import { composeM219Context } from "../src/response/dialogue-context.ts";

const [{ sources: pins, ...route }] = JSON.parse(
  await readFile(globalThis.process.env.LW_ARCHIVE_POLICY_FILE, "utf8"),
);
assert.equal(route.guild_id, "43101");
assert.equal(pins[0].message_id, "43110");
const adapter = archiveAdapter(globalThis.process.env);
const signal = globalThis.AbortSignal.timeout(6000);
const sources = await adapter.retrieve(route, "Harbor reopened", signal);
assert.deepEqual(
  sources.map((s) => s.message_id),
  ["43110", "43111"],
);
const page = await adapter.events(route, undefined, signal);
assert.deepEqual(
  page?.sources.map((s) => s.message_id),
  ["43110", "43111"],
);
assert.ok(page.cursor);
assert.deepEqual(
  (await adapter.events(route, page.cursor, signal))?.sources,
  [],
);
assert.deepEqual(
  await adapter.retrieve({ ...route, thread_id: null }, "Harbor", signal),
  [],
);
const prompt = composeM219Context({
  historicalReports: sources.map((row) => ({ report: row.content })),
  currentSceneAndInteraction: { requestText: "When did the harbor reopen?" },
});
assert.match(prompt, /Harbor reopened at dawn/u);
assert.doesNotMatch(prompt, /SECRET|discord\.com/u);
globalThis.console.log(
  "M4 PostgreSQL -> loopback HTTP -> LW adapter -> prompt PASS",
);
