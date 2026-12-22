import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { evaluateFlag, matchesCondition } from "../src/engine.ts";
import { createEdgeFlagServer } from "../src/server.ts";
import type { FlagBundle } from "../src/types.ts";
import { handleWorkerRequest } from "../src/worker.ts";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("EdgeFlag hardening", () => {
  it("blocks prototype lookups in flags and context and rejects overly long regexes", () => {
    const bundle: FlagBundle = {
      version: "1.0.0",
      flags: {
        real: { enabled: true, fallbackValue: false, defaultValue: true },
      },
    };
    assert.equal(evaluateFlag(bundle, "constructor", {}, "safe").reason, "FLAG_NOT_FOUND");
    assert.equal(evaluateFlag(bundle, "toString", {}, "safe").reason, "FLAG_NOT_FOUND");
    assert.equal(evaluateFlag(bundle, "__proto__", {}, "safe").reason, "FLAG_NOT_FOUND");
    assert.equal(
      matchesCondition({ attribute: "toString", operator: "contains", value: "function" }, {}),
      false,
    );
    assert.equal(
      matchesCondition({ attribute: "x", operator: "regex", value: "a".repeat(300) }, { x: "aaa" }),
      false,
    );
  });

  it("handles XSS-safe admin HTML, 400 bad JSON/URI, 413 oversized body, and auth checks", async () => {
    const bundle: FlagBundle = {
      version: "1.0.0",
      flags: {
        beta: { enabled: true, fallbackValue: false, defaultValue: true },
      },
    };
    const server = createEdgeFlagServer({ bundle, adminToken: "edge-secret" });
    const baseUrl = await listen(server);

    try {
      const html = await fetch(`${baseUrl}/`).then((r) => r.text());
      assert.ok(!html.includes(".innerHTML"));
      assert.ok(!html.includes("onclick="));
      assert.ok(html.includes("textContent"));

      const badJson = await fetch(`${baseUrl}/v1/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      });
      assert.equal(badJson.status, 400);

      const badUri = await fetch(`${baseUrl}/v1/flags/%E0%A4%A/kill`, {
        method: "POST",
        headers: { authorization: "Bearer edge-secret" },
      });
      assert.equal(badUri.status, 400);

      const protoKill = await fetch(`${baseUrl}/v1/flags/constructor/kill`, {
        method: "POST",
        headers: { authorization: "Bearer edge-secret" },
      });
      assert.equal(protoKill.status, 404);

      const huge = "x".repeat(1024 * 1024 + 10);
      const hugeRes = await fetch(`${baseUrl}/v1/evaluate`, { method: "POST", body: huge });
      assert.equal(hugeRes.status, 413);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it("hardens Cloudflare Worker handler for auth, bad JSON, malformed URI, and prototype keys", async () => {
    const kv = new Map<string, string>([
      [
        "flags",
        JSON.stringify({
          version: "1.0.0",
          flags: { beta: { enabled: true, fallbackValue: false, defaultValue: true } },
        }),
      ],
    ]);
    const env = {
      FLAGS_KV: {
        get: async (k: string) => kv.get(k) ?? null,
        put: async (k: string, v: string) => {
          kv.set(k, v);
        },
      },
      ADMIN_TOKEN: "w-secret",
    };

    const badJson = await handleWorkerRequest(
      new Request("https://flags.example/v1/evaluate", { method: "POST", body: "{" }),
      env,
    );
    assert.equal(badJson.status, 400);

    const unauth = await handleWorkerRequest(
      new Request("https://flags.example/v1/flags/beta/kill", {
        method: "POST",
        headers: { authorization: "Bearer wrong" },
      }),
      env,
    );
    assert.equal(unauth.status, 401);

    const badUri = await handleWorkerRequest(
      new Request("https://flags.example/v1/flags/%E0%A4%A/kill", {
        method: "POST",
        headers: { authorization: "Bearer w-secret" },
      }),
      env,
    );
    assert.equal(badUri.status, 400);

    const proto = await handleWorkerRequest(
      new Request("https://flags.example/v1/flags/constructor/kill", {
        method: "POST",
        headers: { authorization: "Bearer w-secret" },
      }),
      env,
    );
    assert.equal(proto.status, 404);
  });

  it("supports --config=file and rejects invalid bundles on serve", () => {
    const dir = mkdtempSync(join(tmpdir(), "edgeflag-cli-"));
    const badPath = join(dir, "bad.json");
    writeFileSync(badPath, JSON.stringify({ version: "", flags: {} }), "utf8");
    try {
      const res = spawnSync(
        process.execPath,
        [resolve("bin/edgeflag.ts"), "serve", `--config=${badPath}`],
        { encoding: "utf8" },
      );
      assert.equal(res.status, 1);
      assert.ok(res.stderr.includes("Invalid flag bundle"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
