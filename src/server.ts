import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { evaluateAll, evaluateFlag } from "./engine.ts";
import { fnv1a32 } from "./hash.ts";
import type { EvaluationContext, FlagBundle } from "./types.ts";

function renderAdminHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>EdgeFlag — Kill Switch Console</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, sans-serif; background: #0b0f17; color: #e6edf7; margin: 0; padding: 24px; }
    .wrap { max-width: 860px; margin: 0 auto; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    .sub { color: #8b9bb4; font-size: 13px; margin-bottom: 18px; }
    table { width: 100%; border-collapse: collapse; background: #131a27; border: 1px solid #253147; border-radius: 10px; overflow: hidden; }
    th, td { padding: 10px 12px; border-bottom: 1px solid #253147; text-align: left; font-size: 13px; }
    th { color: #8b9bb4; }
    button { padding: 6px 12px; border-radius: 6px; border: none; cursor: pointer; font-weight: 600; font-size: 12px; }
    .kill { background: #ef4444; color: #fff; }
    .restore { background: #22c55e; color: #052e16; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>EdgeFlag Console</h1>
    <div class="sub">Instant kill switches &amp; live flag bundle — LexKurion</div>
    <table>
      <thead><tr><th>Flag</th><th>Enabled</th><th>Kill Switch</th><th>Fallback</th><th>Action</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </div>
  <script>
    async function load() {
      const bundle = await fetch('/v1/flags').then(r => r.json());
      const rows = document.getElementById('rows');
      rows.innerHTML = Object.entries(bundle.flags).map(([k, f]) => {
        const killed = Boolean(f.killSwitch);
        return '<tr><td><code>' + k + '</code></td><td>' + f.enabled + '</td><td>' + (killed ? 'ACTIVE' : 'off') + '</td>' +
          '<td><code>' + JSON.stringify(f.fallbackValue) + '</code></td>' +
          '<td><button class="' + (killed ? 'restore' : 'kill') + '" onclick="toggle(\\'' + k + '\\',' + (!killed) + ')">' +
          (killed ? 'Restore' : 'Kill Switch') + '</button></td></tr>';
      }).join('');
    }
    async function toggle(key, next) {
      await fetch('/v1/flags/' + encodeURIComponent(key) + '/kill', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ killSwitch: next }),
      });
      await load();
    }
    load();
  </script>
</body>
</html>`;
}

function readJson<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve((raw ? JSON.parse(raw) : {}) as T);
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

export interface EdgeFlagServerOptions {
  bundle: FlagBundle;
  adminToken?: string;
}

export function createEdgeFlagServer(options: EdgeFlagServerOptions): Server {
  const bundle = options.bundle;

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const method = req.method ?? "GET";

      if (method === "GET" && url.pathname === "/") {
        const html = renderAdminHtml();
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, flags: Object.keys(bundle.flags).length });
        return;
      }

      if (method === "GET" && url.pathname === "/v1/flags") {
        const serialized = JSON.stringify(bundle);
        const etag = `"${fnv1a32(serialized).toString(16)}"`;
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { etag });
          res.end();
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "content-length": Buffer.byteLength(serialized),
          etag,
        });
        res.end(serialized);
        return;
      }

      if (method === "POST" && url.pathname === "/v1/evaluate") {
        const body = await readJson<{ flagKey?: string; context?: EvaluationContext }>(req);
        if (body.flagKey) {
          sendJson(res, 200, evaluateFlag(bundle, body.flagKey, body.context ?? {}));
          return;
        }
        sendJson(res, 200, evaluateAll(bundle, body.context ?? {}));
        return;
      }

      const killMatch = url.pathname.match(/^\/v1\/flags\/([^/]+)\/kill$/);
      if (method === "POST" && killMatch) {
        if (options.adminToken && req.headers.authorization !== `Bearer ${options.adminToken}`) {
          sendJson(res, 401, { error: "Unauthorized" });
          return;
        }
        const flagKey = decodeURIComponent(killMatch[1]);
        const flag = bundle.flags[flagKey];
        if (!flag) {
          sendJson(res, 404, { error: `Flag "${flagKey}" not found` });
          return;
        }
        const body = await readJson<{ killSwitch?: boolean }>(req);
        flag.killSwitch = body.killSwitch ?? true;
        bundle.updatedAt = new Date().toISOString();
        sendJson(res, 200, { flagKey, killSwitch: flag.killSwitch });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err: unknown) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}
