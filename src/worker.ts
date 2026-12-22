import { evaluateAll, evaluateFlag } from "./engine.ts";
import { fnv1a32 } from "./hash.ts";
import { BadRequestError, parseEvaluateBody, parseKillBody } from "./request.ts";
import type { FlagBundle } from "./types.ts";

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

function isAuthorized(request: Request, adminToken: string): boolean {
  const auth = request.headers.get("authorization");
  if (!auth) return false;
  return constantTimeEqual(auth, `Bearer ${adminToken}`);
}

export async function handleWorkerRequest(
  request: Request,
  env: EdgeFlagWorkerEnv,
): Promise<Response> {
  try {
    return await route(request, env);
  } catch (err: unknown) {
    if (err instanceof BadRequestError) return jsonResponse({ error: err.message }, 400);
    throw err;
  }
}

async function route(request: Request, env: EdgeFlagWorkerEnv): Promise<Response> {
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
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const { flagKey, context } = parseEvaluateBody(body);
    return jsonResponse(flagKey ? evaluateFlag(bundle, flagKey, context) : evaluateAll(bundle, context));
  }

  const killMatch = url.pathname.match(/^\/v1\/flags\/([^/]+)\/kill$/);
  if (request.method === "POST" && killMatch) {
    if (!env.ADMIN_TOKEN) {
      return jsonResponse({ error: "Kill switch is disabled until the ADMIN_TOKEN secret is set" }, 401);
    }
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
    let body: unknown = {};
    const text = (await request.text()).trim();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }
    }
    flag.killSwitch = parseKillBody(body);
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
