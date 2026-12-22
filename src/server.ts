import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { evaluateAll, evaluateFlag } from "./engine.ts";
import { fnv1a32 } from "./hash.ts";
import { BadRequestError, parseEvaluateBody, parseKillBody } from "./request.ts";
import type { FlagBundle } from "./types.ts";

class PayloadTooLargeError extends Error {
  constructor() {
    super("Payload too large");
    this.name = "PayloadTooLargeError";
  }
}

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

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
    <p>
      <input id="tokenInput" type="password" placeholder="Admin token" aria-label="Admin token" autocomplete="off">
      <span id="notice" role="alert"></span>
    </p>
    <table>
      <thead><tr><th>Flag</th><th>Enabled</th><th>Kill Switch</th><th>Fallback</th><th>Action</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </div>
  <script>
    const tokenInput = document.getElementById('tokenInput');
    const notice = document.getElementById('notice');
    try { tokenInput.value = sessionStorage.getItem('edgeflag-token') || ''; } catch {}
    tokenInput.addEventListener('change', () => {
      try { sessionStorage.setItem('edgeflag-token', tokenInput.value); } catch {}
    });
    async function load() {
      const bundle = await fetch('/v1/flags').then(r => r.json());
      const rows = document.getElementById('rows');
      rows.replaceChildren();
      for (const [k, f] of Object.entries(bundle.flags || {})) {
        const killed = Boolean(f && f.killSwitch);
        const tr = document.createElement('tr');

        const tdKey = document.createElement('td');
        const codeKey = document.createElement('code');
        codeKey.textContent = k;
        tdKey.appendChild(codeKey);

        const tdEnabled = document.createElement('td');
        tdEnabled.textContent = String(Boolean(f && f.enabled));

        const tdKill = document.createElement('td');
        tdKill.textContent = killed ? 'ACTIVE' : 'off';

        const tdFallback = document.createElement('td');
        const codeFb = document.createElement('code');
        codeFb.textContent = JSON.stringify(f ? f.fallbackValue : undefined);
        tdFallback.appendChild(codeFb);

        const tdAction = document.createElement('td');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = killed ? 'restore' : 'kill';
        btn.textContent = killed ? 'Restore' : 'Kill Switch';
        btn.addEventListener('click', () => toggle(k, !killed));
        tdAction.appendChild(btn);

        tr.appendChild(tdKey);
        tr.appendChild(tdEnabled);
        tr.appendChild(tdKill);
        tr.appendChild(tdFallback);
        tr.appendChild(tdAction);
        rows.appendChild(tr);
      }
    }
    async function toggle(key, next) {
      const headers = { 'content-type': 'application/json' };
      if (tokenInput.value) headers.authorization = 'Bearer ' + tokenInput.value;
      const res = await fetch('/v1/flags/' + encodeURIComponent(key) + '/kill', {
        method: 'POST',
        headers,
        body: JSON.stringify({ killSwitch: next }),
      });
      notice.textContent = res.ok ? ''
        : res.status === 401 ? 'Not changed: enter the correct admin token.'
        : 'Not changed: the server answered ' + res.status + '.';
      await load();
    }
    load();
  </script>
</body>
</html>`;
}

function readJson(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    req.on("data", (c: Buffer) => {
      if (settled) return;
      size += c.length;
      if (size > maxBytes) {
        settled = true;
        reject(new PayloadTooLargeError());
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new BadRequestError("Invalid JSON body"));
      }
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Without a token, only this machine may flip kill switches, and never from another website's page. */
function isLocalRequest(req: IncomingMessage): boolean {
  if (!LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? "")) return false;
  const host = `http://${req.headers.host ?? ""}`;
  if (!URL.canParse(host) || !LOOPBACK_HOSTS.has(new URL(host).hostname)) return false;
  const origin = req.headers.origin;
  return origin === undefined || origin === new URL(host).origin;
}

function isAuthorized(req: IncomingMessage, adminToken?: string): boolean {
  if (!adminToken) return isLocalRequest(req);
  const auth = req.headers.authorization;
  if (typeof auth !== "string") return false;
  const expected = Buffer.from(`Bearer ${adminToken}`, "utf8");
  const actual = Buffer.from(auth, "utf8");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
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
      if (!URL.canParse(req.url ?? "/", "http://127.0.0.1")) {
        throw new BadRequestError("Malformed request URL");
      }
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
        const { flagKey, context } = parseEvaluateBody(await readJson(req));
        sendJson(res, 200, flagKey ? evaluateFlag(bundle, flagKey, context) : evaluateAll(bundle, context));
        return;
      }

      const killMatch = url.pathname.match(/^\/v1\/flags\/([^/]+)\/kill$/);
      if (method === "POST" && killMatch) {
        if (!isAuthorized(req, options.adminToken)) {
          sendJson(res, 401, { error: "Unauthorized" });
          return;
        }
        const flagKey = safeDecodeURIComponent(killMatch[1]);
        if (flagKey === null) {
          sendJson(res, 400, { error: "Malformed flag key encoding" });
          return;
        }
        if (!Object.hasOwn(bundle.flags, flagKey)) {
          sendJson(res, 404, { error: `Flag "${flagKey}" not found` });
          return;
        }
        const flag = bundle.flags[flagKey];
        flag.killSwitch = parseKillBody(await readJson(req));
        bundle.updatedAt = new Date().toISOString();
        sendJson(res, 200, { flagKey, killSwitch: flag.killSwitch });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err: unknown) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      if (err instanceof BadRequestError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}
