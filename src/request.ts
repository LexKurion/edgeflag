import type { EvaluationContext } from "./types.ts";

/** Request-body checks shared by the Node server and the Worker. Each throws a BadRequestError. */
export class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseEvaluateBody(body: unknown): { flagKey?: string; context: EvaluationContext } {
  if (!isObject(body)) throw new BadRequestError("Body must be a JSON object");
  const { flagKey, context = {} } = body;
  if (flagKey !== undefined && typeof flagKey !== "string") {
    throw new BadRequestError('"flagKey" must be a string');
  }
  if (!isObject(context)) throw new BadRequestError('"context" must be a JSON object');
  return { flagKey, context };
}

export function parseKillBody(body: unknown): boolean {
  if (!isObject(body)) throw new BadRequestError("Body must be a JSON object");
  const { killSwitch = true } = body;
  if (typeof killSwitch !== "boolean") throw new BadRequestError('"killSwitch" must be true or false');
  return killSwitch;
}
