<p align="center">
  <img src="https://raw.githubusercontent.com/LexKurion/.github/main/assets/icons/edgeflag.svg" width="76" height="76" alt="edgeflag icon" />
</p>

<h1 align="center">edgeflag</h1>

<p align="center">Edge-native feature flags, deterministic rollouts & instant kill switches.</p>

<p align="center">
  <a href="https://github.com/LexKurion/edgeflag/actions/workflows/ci.yml"><img src="https://github.com/LexKurion/edgeflag/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Node-%3E%3D22.18-1d4ed8?style=flat-square&logo=node.js&logoColor=white" alt="Node >=22.18" />
  <img src="https://img.shields.io/badge/Dependencies-0%20runtime-0f172a?style=flat-square" alt="Zero Dependencies" />
  <a href="https://github.com/sponsors/lexkurion"><img src="https://img.shields.io/badge/Sponsor-LexKurion-ea4aaa?style=flat-square&logo=githubsponsors&logoColor=white" alt="Sponsor LexKurion" /></a>
</p>

---

Edge-native **feature flags, deterministic percentage rollouts & instant kill switches** that run identically in **Cloudflare Workers, browsers, and Node.js** — zero dependencies, built as a small self-hosted option.

## Why It Exists

Toggling features safely should not need a paid per-seat service or a database cluster. `edgeflag` evaluates flags purely in-memory from a JSON bundle served with HTTP `ETag` caching or Cloudflare Workers KV.

## Features

- **Pure Edge Core (`@lexkurion/edgeflag/core`):** Zero Node.js imports — works in Cloudflare Workers, Deno, Bun, browsers, and Node.js.
- **Deterministic Rollouts:** FNV-1a 32-bit sticky bucketing for percentage rollouts and weighted A/B variants.
- **Rich Targeting Rules:** `eq`, `neq`, `in`, `not_in`, `contains`, `starts_with`, `ends_with`, `gt`, `gte`, `lt`, `lte`, `semver_gte`, `regex`.
- **Kill Switches:** One API call (or click in the built-in console) forces `fallbackValue`. Clients pick it up on their next refresh; the Worker also allows 10 seconds of HTTP caching.
- **ETag Polling SDK:** `EdgeFlagClient` keeps the last good flags if a refresh fails or returns an invalid bundle, and uses `If-None-Match` (`304 Not Modified`) to save bandwidth.
- **GitOps Diff & Risk Checks (`edgeflag diff`):** Compare two flag bundles, flag risky changes (`FLAG_REMOVED`, `KILL_SWITCH_CHANGED`, `FULL_ROLLOUT_100`, `FALLBACK_CHANGED`), and emit Markdown summaries via `action.yml`.
- **Cloudflare Worker Ready:** Ships with `src/worker.ts` and `wrangler.jsonc`.

## Quickstart

Requires **Node.js >=22.18.0** (for the CLI/server). `@lexkurion/edgeflag/core` has zero Node.js imports and also runs in Cloudflare Workers and browsers.

### Via npm / npx

```bash
npm install @lexkurion/edgeflag

# 1. Create starter bundle
npx @lexkurion/edgeflag init --out flags.json

# 2. Validate bundle schema
npx @lexkurion/edgeflag validate flags.json

# 3. Evaluate a flag locally
npx @lexkurion/edgeflag eval new-checkout --config flags.json --context '{"userId":"u42","plan":"enterprise"}'

# 4. Diff flag bundles and flag risky changes
npx @lexkurion/edgeflag diff --before flags.base.json --after flags.json --format markdown --fail-on-risk

# 5. Run the local server + Kill-Switch Console
npx @lexkurion/edgeflag serve --config flags.json --port 8788
```

### Programmatic Usage

```ts
// Node.js (includes server & Worker helpers)
import { evaluateFlag, EdgeFlagClient, createEdgeFlagServer } from "@lexkurion/edgeflag";

// Edge / browser-safe core (zero Node.js imports)
import { evaluateFlag, diffBundles, EdgeFlagClient, computeBucket } from "@lexkurion/edgeflag/core";
```

### From source

```bash
node ./bin/edgeflag.ts init --out flags.json
node ./bin/edgeflag.ts validate flags.json
node ./bin/edgeflag.ts eval new-checkout --config flags.json --context '{"userId":"u42","plan":"enterprise"}'
node ./bin/edgeflag.ts serve --config flags.json --port 8788
```

## Admin Token

The token protects the kill switch. Flag definitions and evaluation stay publicly readable, so do not put secrets in them.

- **Local server:** pass `--token <adminToken>` and type the same token in the console. Without it, only requests from your own machine can flip a switch, and `serve` refuses to listen on any other address.
- **Worker:** set the `ADMIN_TOKEN` secret. Until it is set, the kill endpoint answers `401`.

Kill switches flipped on the local server live in memory; `flags.json` is not changed.

On the Worker, kill switches flipped at the same moment can overwrite each other. Flip them one at a time and check the result with `GET /v1/flags`.

`regex` rules run as written, so only accept bundles from people you trust: a badly written expression can be slow on long values.

## Deploy to Cloudflare Workers

Update the KV namespace ID in `wrangler.jsonc`, upload your `flags.json` under KV key `flags`, set the admin token, and deploy:

```bash
npx wrangler kv key put flags --path flags.json --binding FLAGS_KV --remote
npx wrangler secret put ADMIN_TOKEN
npx wrangler deploy
```

## GitHub Actions (GitOps)

On a pull request, compare `flags.json` with the version on the target branch (it must already exist there):

```yaml
on: pull_request
jobs:
  flags:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: git show "origin/${GITHUB_BASE_REF}:flags.json" > "$RUNNER_TEMP/flags.base.json"
      - uses: LexKurion/edgeflag@v0.1.2
        with:
          config: flags.json
          base-config: ${{ runner.temp }}/flags.base.json
          fail-on-risk: "true"
```

It reports removed flags, kill switch changes, fallback changes, and flags that start serving a new value to everyone. Changes to partial rollouts and targeted rules are listed but not treated as risks.

## Testing

```bash
node --test
```

## Sponsor LexKurion

If `edgeflag` helps you ship safely without seat-tax bills, consider sponsoring at [github.com/sponsors/lexkurion](https://github.com/sponsors/lexkurion). Corporate tiers: `sponsors@lexkurion.com`.

## Repository & License

- GitHub: [github.com/LexKurion/edgeflag](https://github.com/LexKurion/edgeflag)
- MIT © 2026 [LexKurion](https://lexkurion.com)

---

## Part of the LexKurion Open-Source Suite

Built by **[LexKurion Technology](https://lexkurion.com)** — zero-dependency, MIT-licensed production infrastructure.

- Browse all 12 tools: **[github.com/LexKurion](https://github.com/LexKurion)** · **[lexkurion.com/open-source.html](https://lexkurion.com/open-source.html)**
- Back ongoing maintenance: **[GitHub Sponsors](https://github.com/sponsors/lexkurion)**
