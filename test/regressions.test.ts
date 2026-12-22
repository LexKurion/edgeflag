import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { validateBundle } from "../src/engine.ts";
import { EdgeFlagClient } from "../src/sdk.ts";
import { createEdgeFlagServer } from "../src/server.ts";
import type { FlagBundle } from "../src/types.ts";
import { handleWorkerRequest } from "../src/worker.ts";

const CLI = fileURLToPath(new URL("../bin/edgeflag.ts", import.meta.url));

function bundle(extra: Record<string, unknown> = {}): FlagBundle {
  return { version: "1", flags: { f: { enabled: true, fallbackValue: false, ...extra } } };
}

function workerEnv(adminToken?: string) {
  const kv = new Map([["flags", JSON.stringify(bundle())]]);
  return {
    kv,
    env: {
      ADMIN_TOKEN: adminToken,
      FLAGS_KV: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v) },
    },
  };
}

const BAD_EVALUATE_BODIES = ["null", "[]", '"x"', '{"context":null}', '{"context":"x"}', '{"flagKey":1}'];
const BAD_KILL_BODIES = ["null", "[]", '{"killSwitch":"false"}', '{"killSwitch":null}', '{"killSwitch":0}'];

describe("Worker", () => {
  const post = (path: string, body: string, token?: string) =>
    new Request(`https://flags.example${path}`, {
      method: "POST",
      body,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it("keeps the kill switch closed until ADMIN_TOKEN is set", async () => {
    const { env, kv } = workerEnv();
    const before = kv.get("flags");
    const res = await handleWorkerRequest(post("/v1/flags/f/kill", ""), env);
    assert.equal(res.status, 401);
    assert.match(await res.text(), /ADMIN_TOKEN/);
    assert.equal((await handleWorkerRequest(post("/v1/flags/f/kill", "", "undefined"), env)).status, 401);
    assert.equal(kv.get("flags"), before);
  });

  it("answers 400 to malformed bodies without changing flags", async () => {
    const { env, kv } = workerEnv("t0ken");
    const before = kv.get("flags");
    for (const body of BAD_EVALUATE_BODIES) {
      assert.equal((await handleWorkerRequest(post("/v1/evaluate", body), env)).status, 400, body);
    }
    for (const body of BAD_KILL_BODIES) {
      assert.equal((await handleWorkerRequest(post("/v1/flags/f/kill", body, "t0ken"), env)).status, 400, body);
    }
    assert.equal(kv.get("flags"), before);
    assert.equal((await handleWorkerRequest(post("/v1/flags/f/kill", "", "t0ken"), env)).status, 200);
    assert.equal(JSON.parse(kv.get("flags")!).flags.f.killSwitch, true);
  });
});

describe("Server", () => {
  async function withServer(
    options: Parameters<typeof createEdgeFlagServer>[0],
    run: (send: (method: string, path: string, body?: string, headers?: Record<string, string>) => Promise<number>, url: string) => Promise<void>,
  ): Promise<void> {
    const server = createEdgeFlagServer(options);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    try {
      await run(
        (method, path, body = "", headers = {}) =>
          new Promise((resolve, reject) => {
            request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
            }).on("error", reject).end(body);
          }),
        `http://127.0.0.1:${port}`,
      );
    } finally {
      server.close();
    }
  }

  it("without a token lets only this machine flip a kill switch", async () => {
    const flags = bundle();
    await withServer({ bundle: flags }, async (send, url) => {
      assert.equal(await send("POST", "/v1/flags/f/kill", "", { origin: "https://evil.example" }), 401);
      assert.equal(await send("POST", "/v1/flags/f/kill", "", { host: "evil.example" }), 401);
      assert.equal(flags.flags.f.killSwitch, undefined);
      assert.equal(await send("POST", "/v1/flags/f/kill", "", { origin: url }), 200);
      assert.equal(flags.flags.f.killSwitch, true);
    });
  });

  it("answers 400 to malformed requests without changing flags", async () => {
    const flags = bundle();
    await withServer({ bundle: flags }, async (send) => {
      assert.equal(await send("GET", "//"), 400);
      for (const body of BAD_EVALUATE_BODIES) assert.equal(await send("POST", "/v1/evaluate", body), 400, body);
      for (const body of BAD_KILL_BODIES) assert.equal(await send("POST", "/v1/flags/f/kill", body), 400, body);
      assert.equal(flags.flags.f.killSwitch, undefined);
    });
  });

  it("serves a console that sends the admin token", async () => {
    await withServer({ bundle: bundle(), adminToken: "t0ken" }, async (_send, url) => {
      const html = await fetch(url).then((r) => r.text());
      assert.match(html, /id="tokenInput"/);
      assert.match(html, /headers\.authorization = 'Bearer ' \+ tokenInput\.value/);
    });
  });
});

describe("Bundle validation", () => {
  const regexRule = (value: unknown) => ({ rules: [{ conditions: [{ attribute: "a", operator: "regex", value }], serve: true }] });

  it("rejects values that would silently misbehave", () => {
    for (const extra of [
      { killSwitch: "false" },
      { rollout: null },
      { rollout: {} },
      { rollout: { percentage: "25" } },
      { rollout: { percentage: 101 } },
      { rollout: { percentage: 5, attribute: 1 } },
      { rollout: { variants: [] } },
      { rollout: { variants: [null] } },
      { rollout: { variants: [{ value: 1, weight: "1" }] } },
      { rollout: { variants: [{ value: 1, weight: -1 }, { value: 2, weight: 3 }] } },
      { rollout: { variants: [{ value: 1, weight: 0 }] } },
      regexRule("("),
      regexRule("a".repeat(257)),
      regexRule(1),
    ]) {
      assert.equal(validateBundle(bundle(extra)).valid, false, JSON.stringify(extra));
    }
  });

  it("accepts valid values", () => {
    for (const extra of [
      { killSwitch: false },
      { rollout: { percentage: 0 } },
      { rollout: { variants: [{ value: 1, weight: 0 }, { value: 2, weight: 1 }] } },
      regexRule("^a+$"),
    ]) {
      assert.deepEqual(validateBundle(bundle(extra)).errors, []);
    }
  });
});

describe("Client", () => {
  it("keeps the last good flags when a refresh returns an invalid bundle", async () => {
    const server = createServer((_req, res) => res.writeHead(200, { etag: '"bad"' }).end('{"error":"oops"}'));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const client = new EdgeFlagClient({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        bundle: bundle({ defaultValue: true }),
      });
      await assert.rejects(client.refresh(), /invalid bundle/);
      assert.equal(client.isEnabled("f"), true);
    } finally {
      server.close();
    }
  });
});

describe("CLI", () => {
  it("fails instead of guessing", () => {
    const dir = mkdtempSync(join(tmpdir(), "edgeflag-"));
    try {
      const good = join(dir, "good.json");
      const bad = join(dir, "bad.json");
      writeFileSync(good, JSON.stringify(bundle()));
      writeFileSync(bad, JSON.stringify(bundle({ killSwitch: "false" })));
      const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 10_000 });
      for (const [args, message] of [
        [["serve", "--config", good, "--host", "0.0.0.0"], /--token/],
        [["serve", "--config", good, "--token"], /--token needs a value/],
        [["eval", "f", "--config", bad], /killSwitch must be a boolean/],
        [["eval", "f", "--config"], /--config needs a value/],
      ] as const) {
        const res = run(...args);
        assert.equal(res.status, 1, args.join(" "));
        assert.match(res.stderr, message);
      }
      assert.equal(run("eval", "f", "--config", good).status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
