# M4 · Optional historical evidence for native NPC turns

The [DAB-024 contract and DEV acceptance procedure](https://github.com/Strisko-SVK/discord-archive-bot/blob/feat/m4-living-world-integration/docs/M4-acceptance.md) define the two endpoints, paired grants, role, source pins, webhook configuration and live tests. Keep `LW_ARCHIVE_ENABLED=0` until the DEV routes are known. The archive has no access to the LW database.

## What the adapter can use

Only a verified native Discord turn using a local or RAON provider can request evidence. The runtime supplies the actual world, guild, scene, NPC, parent and optional thread. A reviewed local JSON manifest must agree with the archive server. Every approved fact must be safe to repeat in the entire destination scene. Cross-parent sources also require current campaign and Discord access for the player and bot. The existing Discord inspector requires send permission as well as read access.

The adapter sends the redacted question, truncated to 500 characters, to loopback. It accepts up to three server results and validates route, source type, digest, visibility and link. The prompt receives at most two dated reports of up to 400 characters each. Use short standalone posts. IDs, hashes, URLs and author metadata stay in the adapter result. The prompt treats reports as untrusted history. Evidence is rechecked at generation and delivery boundaries.

Archived turns retain the usual interaction record and an `npc-speech-archive-v1` marker. They are excluded from future conversational history and automatic turn enrichment. Reply routing may still locate the relevant NPC. There is no permanent import into memory, knowledge, tasks or the world state. The separate `events` method is available for explicitly scoped reads. No background polling starts.

## Failure behavior and verification

- Disabled or missing configuration, denied access, timeouts, malformed responses, drift and outages return no initial evidence. There is no retry or stale cache. If evidence disappears after selection, the sensitive turn is blocked.
- Use `LW_ARCHIVE_POLICY_FILE`, `LW_ARCHIVE_TOKEN`, `LW_ARCHIVE_PORT` (18084) and `LW_ARCHIVE_TIMEOUT_MS` (800, range 50–2000 per request). Use a separate bearer for each world. Avoid logging manifests, tokens, source text or prompts. Diagnostics only distinguish evidence from no evidence.
- Run `pnpm typecheck` and `pnpm test`. On the isolated PostgreSQL 17 CI database with migration 0022 applied, run `pnpm test:db`. The native fixture checks simulated provider and webhook delivery, another thread and revocation. DAB can launch `scripts/m4-archive-smoke.mjs` with its own disposable credentials to verify both implementations against real HTTP.
- The paired smoke and simulated local provider cannot establish how the deployed model behaves. Keep live Discord acceptance open until the DEV user, NPC, ACL, actual inference and webhook path have passed the linked checks.
