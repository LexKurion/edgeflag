import { evaluateAll, evaluateFlag } from "./engine.ts";
import { fnv1a32 } from "./hash.ts";
import type { EvaluationContext, FlagBundle } from "./types.ts";

export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface EdgeFlagWorkerEnv {
  FLAGS_KV: KVNamespaceLike;
  FLAGS_KEY?: string;
  ADMIN_TOKEN?: string;
}

function jsonResponse(payload: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isAuthorized(request: Request, adminToken?: string): boolean {
  if (!adminToken) return true;
  const auth = request.headers.get("authorization");
  if (!auth) return false;
  return constantTimeEqual(auth, `Bearer ${adminToken}`);
}

export async function handleWorkerRequest(
  request: Request,
  env: EdgeFlagWorkerEnv,
): Promise<Response> {
  const url = new URL(request.url);
  const kvKey = env.FLAGS_KEY ?? "flags";
  const raw = (await env.FLAGS_KV.get(kvKey)) ?? '{"version":"0","flags":{}}';
  const etag = `"${fnv1a32(raw).toString(16)}"`;

  if (request.method === "GET" && url.pathname === "/v1/flags") {
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers: { etag } });
    }
    return new Response(raw, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=10",
        etag,
      },
    });
  }

  const bundle = JSON.parse(raw) as FlagBundle;

  if (request.method === "POST" && url.pathname === "/v1/evaluate") {
    let body: { flagKey?: string; context?: EvaluationContext };
    try {
      body = (await request.json()) as { flagKey?: string; context?: EvaluationContext };
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    if (body.flagKey) {
      return jsonResponse(evaluateFlag(bundle, body.flagKey, body.context ?? {}));
    }
    return jsonResponse(evaluateAll(bundle, body.context ?? {}));
  }

  const killMatch = url.pathname.match(/^\/v1\/flags\/([^/]+)\/kill$/);
  if (request.method === "POST" && killMatch) {
    if (!isAuthorized(request, env.ADMIN_TOKEN)) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    let flagKey: string;
    try {
      flagKey = decodeURIComponent(killMatch[1]);
    } catch {
      return jsonResponse({ error: "Malformed flag key encoding" }, 400);
    }
    if (!Object.hasOwn(bundle.flags, flagKey)) {
      return jsonResponse({ error: `Flag "${flagKey}" not found` }, 404);
    }
    const flag = bundle.flags[flagKey];
    let body: { killSwitch?: boolean } = {};
    const text = (await request.text()).trim();
    if (text) {
      try {
        body = JSON.parse(text) as { killSwitch?: boolean };
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }
    }
    flag.killSwitch = body.killSwitch ?? true;
    bundle.updatedAt = new Date().toISOString();
    await env.FLAGS_KV.put(kvKey, JSON.stringify(bundle));
    return jsonResponse({ flagKey, killSwitch: flag.killSwitch });
  }

  return jsonResponse({ error: "Not found" }, 404);
}

export default {
  fetch(request: Request, env: EdgeFlagWorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};
