# @lexkurion/edgeflag

Edge-native **feature flags, deterministic percentage rollouts & instant kill switches** that run identically in **Cloudflare Workers, browsers, and Node.js** — zero dependencies, built as a lean alternative to LaunchDarkly.

## Why It Exists

Most teams pay thousands per year for LaunchDarkly seats or run heavy Postgres + Redis clusters just to toggle features safely. `edgeflag` evaluates flags purely in-memory from a JSON bundle served with HTTP `ETag` caching or Cloudflare Workers KV.

## Features

- **Pure Edge Core (`@lexkurion/edgeflag/core`):** Zero Node.js imports — works in Cloudflare Workers, Deno, Bun, browsers, and Node.js.
- **Deterministic Rollouts:** FNV-1a 32-bit sticky bucketing for percentage rollouts and weighted A/B variants.
- **Rich Targeting Rules:** `eq`, `neq`, `in`, `not_in`, `contains`, `starts_with`, `ends_with`, `gt`, `gte`, `lt`, `lte`, `semver_gte`, `regex`.
- **Instant Kill Switches:** One API call (or click in the built-in console) forces `fallbackValue` across all evaluators.
- **ETag Polling SDK:** `EdgeFlagClient` uses `If-None-Match` (`304 Not Modified`) for minimal bandwidth and safe local fallback.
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

# 4. Run the local server + Kill-Switch Console
npx @lexkurion/edgeflag serve --config flags.json --port 8788
```

### Programmatic Usage

```ts
// Node.js (includes server & Worker helpers)
import { evaluateFlag, EdgeFlagClient, createEdgeFlagServer } from "@lexkurion/edgeflag";

// Edge / browser-safe core (zero Node.js imports)
import { evaluateFlag, EdgeFlagClient, computeBucket } from "@lexkurion/edgeflag/core";
```

### From source

```bash
node ./bin/edgeflag.ts init --out flags.json
node ./bin/edgeflag.ts validate flags.json
node ./bin/edgeflag.ts eval new-checkout --config flags.json --context '{"userId":"u42","plan":"enterprise"}'
node ./bin/edgeflag.ts serve --config flags.json --port 8788
```

## Deploy to Cloudflare Workers

Update the KV namespace ID in `wrangler.jsonc`, upload your `flags.json` under KV key `flags`, and deploy with Wrangler.

## Testing

```bash
node --test
```

## Sponsor LexKurion

If `edgeflag` helps you ship safely without seat-tax bills, consider sponsoring at [github.com/sponsors/lexkurion](https://github.com/sponsors/lexkurion). Corporate tiers: `sponsors@lexkurion.com`.

## Repository & License

- GitHub: [github.com/LexKurion/edgeflag](https://github.com/LexKurion/edgeflag)
- MIT © 2026 [LexKurion](https://lexkurion.com)
