import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { EdgeFlagClient } from "../src/sdk.ts";
import { createEdgeFlagServer } from "../src/server.ts";
import type { FlagBundle } from "../src/types.ts";
import { handleWorkerRequest } from "../src/worker.ts";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("EdgeFlag server, SDK & Worker", () => {
  it("supports ETag 304 caching, SDK polling, and instant kill-switch toggle", async () => {
    const bundle: FlagBundle = {
      version: "1.0.0",
      flags: {
        "ai-assistant": {
          enabled: true,
          killSwitch: false,
          fallbackValue: false,
          defaultValue: true,
        },
      },
    };

    const server = createEdgeFlagServer({ bundle, adminToken: "secret-tok" });
    const baseUrl = await listen(server);
    const client = new EdgeFlagClient({ url: `${baseUrl}/v1/flags` });

    try {
      const r1 = await client.refresh();
      assert.equal(r1.updated, true);
      assert.equal(r1.status, 200);
      assert.equal(client.isEnabled("ai-assistant"), true);

      // Unchanged -> 304 Not Modified
      const r2 = await client.refresh();
      assert.equal(r2.updated, false);
      assert.equal(r2.status, 304);

      // Unauthorized kill switch denied
      const unauth = await fetch(`${baseUrl}/v1/flags/ai-assistant/kill`, { method: "POST" });
      assert.equal(unauth.status, 401);

      // Authorized kill switch flips flag immediately
      const kill = await fetch(`${baseUrl}/v1/flags/ai-assistant/kill`, {
        method: "POST",
        headers: {
          authorization: "Bearer secret-tok",
          "content-type": "application/json",
        },
        body: JSON.stringify({ killSwitch: true }),
      });
      assert.equal(kill.status, 200);

      const r3 = await client.refresh();
      assert.equal(r3.updated, true);
      assert.equal(client.isEnabled("ai-assistant"), false);
      assert.equal(client.evaluate("ai-assistant").reason, "KILL_SWITCH");
    } finally {
      client.close();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it("runs cleanly inside Cloudflare Worker handler with KV mock", async () => {
    const kv = new Map<string, string>();
    kv.set(
      "flags",
      JSON.stringify({
        version: "1.0.0",
        flags: { beta: { enabled: true, fallbackValue: false, defaultValue: true } },
      }),
    );

    const env = {
      FLAGS_KV: {
        get: async (k: string) => kv.get(k) ?? null,
        put: async (k: string, v: string) => {
          kv.set(k, v);
        },
      },
      ADMIN_TOKEN: "w-token",
    };

    const evalRes = await handleWorkerRequest(
      new Request("https://flags.example/v1/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ flagKey: "beta" }),
      }),
      env,
    );
    assert.equal(evalRes.status, 200);
    const data = (await evalRes.json()) as { value: boolean };
    assert.equal(data.value, true);
  });
});
