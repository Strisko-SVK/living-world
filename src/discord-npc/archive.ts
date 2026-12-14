import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";

const id = z.string().regex(/^[1-9][0-9]{0,19}$/u);
const routeSchema = z
  .object({
    world_id: z.string().uuid(),
    guild_id: id,
    scene_id: z.string().uuid(),
    npc_id: z.string().uuid(),
    channel_id: id,
    thread_id: id.nullable(),
  })
  .strict();
const pin = z
  .object({
    message_id: id,
    channel_id: id,
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    visibility: z.literal("scene_public"),
  })
  .strict();
const grant = routeSchema.extend({ sources: z.array(pin).min(1).max(256) });
const source = pin.extend({
  kind: z.literal("discord_parent_message"),
  author_id: id,
  content: z.string().min(1).max(4000),
  created_at: z.string().datetime({ offset: true }),
  source_url: z.string(),
});
const reply = z
  .object({
    route: routeSchema,
    version: z.literal("archive-npc-v1"),
    sources: z.array(source).max(3),
  })
  .strict();
const page = reply.extend({
  cursor: z.string().min(1).max(80).nullable(),
  has_more: z.boolean(),
});
export type ArchiveRoute = z.infer<typeof routeSchema>;
export type ArchiveSource = z.infer<typeof source>;
const same = (a: ArchiveRoute, b: ArchiveRoute) =>
  routeSchema.keyof().options.every((k) => a[k] === b[k]);

// No arbitrary host, DB credentials, shared memory cache, redirects or retries.
// The local manifest independently limits what a compromised response can supply.
export function archiveAdapter(
  env: NodeJS.ProcessEnv,
  http: typeof fetch = fetch,
) {
  async function request(
    route: ArchiveRoute,
    operation: { question: string } | { cursor?: string },
    signal: AbortSignal,
  ) {
    if (env.LW_ARCHIVE_ENABLED !== "1" || signal.aborted) return null;
    const token = env.LW_ARCHIVE_TOKEN;
    const file = env.LW_ARCHIVE_POLICY_FILE;
    const port = Number(env.LW_ARCHIVE_PORT ?? "18084");
    const ms = Number(env.LW_ARCHIVE_TIMEOUT_MS ?? "800");
    if (
      !file ||
      !token ||
      !/^[!-~]{32,256}$/u.test(token) ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      !Number.isInteger(ms) ||
      ms < 50 ||
      ms > 2000
    )
      return null;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
    try {
      routeSchema.parse(route);
      const grants = z
        .array(grant)
        .max(256)
        .parse(
          JSON.parse(
            await readFile(file, { encoding: "utf8", signal: deadline }),
          ),
        );
      const matches = grants.filter((g) => same(g, route));
      if (matches.length !== 1) return null;
      const pins = new Map(matches[0].sources.map((p) => [p.message_id, p]));
      if (pins.size !== matches[0].sources.length) return null;
      const search = "question" in operation;
      const url =
        "http://127.0.0.1:" + port + "/v1/" + (search ? "retrieve" : "events");
      const response = await http(url, {
        method: "POST",
        redirect: "error",
        signal: deadline,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({ ...route, ...operation, limit: 3 }),
      });
      const length = Number(response.headers.get("content-length"));
      if (
        response.status !== 200 ||
        response.redirected ||
        (response.url && response.url !== url) ||
        !response.headers.get("content-type")?.startsWith("application/json") ||
        response.headers.has("content-encoding") ||
        !Number.isInteger(length) ||
        length < 1 ||
        length > 100000
      ) {
        await response.body?.cancel();
        return null;
      }
      const data = (search ? reply : page).parse(await response.json());
      if (deadline.aborted || !same(data.route, route)) return null;
      for (const row of data.sources) {
        const approved = pins.get(row.message_id);
        if (
          !approved ||
          row.channel_id !== approved.channel_id ||
          row.sha256 !== approved.sha256 ||
          createHash("sha256").update(row.content).digest("hex") !==
            row.sha256 ||
          Date.parse(row.created_at) > Date.now() ||
          row.source_url !==
            "https://discord.com/channels/" +
              route.guild_id +
              "/" +
              row.channel_id +
              "/" +
              row.message_id
        )
          return null;
        pins.delete(row.message_id);
      }
      return data;
    } catch {
      return null;
    }
  }
  return {
    async retrieve(route: ArchiveRoute, question: string, signal: AbortSignal) {
      return (
        (await request(route, { question: question.slice(0, 500) }, signal))
          ?.sources ?? []
      );
    },
    async events(
      route: ArchiveRoute,
      cursor: string | undefined,
      signal: AbortSignal,
    ) {
      const data = await request(route, { cursor }, signal);
      return data && "cursor" in data ? data : null;
    },
  };
}
