import { evaluateFlag, validateBundle } from "./engine.ts";
import type { EvaluationContext, EvaluationResult, FlagBundle } from "./types.ts";

export interface EdgeFlagClientOptions {
  bundle?: FlagBundle;
  url?: string;
  pollIntervalMs?: number;
  headers?: Record<string, string>;
}

export class EdgeFlagClient {
  private bundle: FlagBundle;
  private readonly url?: string;
  private readonly headers: Record<string, string>;
  private etag: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: EdgeFlagClientOptions) {
    this.bundle = options.bundle ?? { version: "0", flags: {} };
    this.url = options.url;
    this.headers = options.headers ?? {};

    if (this.url && options.pollIntervalMs && options.pollIntervalMs > 0) {
      this.timer = setInterval(() => {
        void this.refresh().catch(() => {});
      }, options.pollIntervalMs);
      this.timer.unref?.();
    }
  }

  async refresh(): Promise<{ updated: boolean; status: number }> {
    if (!this.url) {
      return { updated: false, status: 200 };
    }

    const reqHeaders: Record<string, string> = { ...this.headers };
    if (this.etag) {
      reqHeaders["if-none-match"] = this.etag;
    }

    const res = await fetch(this.url, { headers: reqHeaders });
    if (res.status === 304) {
      return { updated: false, status: 304 };
    }
    if (!res.ok) {
      throw new Error(`EdgeFlag refresh failed with HTTP ${res.status}`);
    }

    const nextBundle: unknown = await res.json();
    const outcome = validateBundle(nextBundle);
    if (!outcome.valid) {
      // Keep serving the last good flags.
      throw new Error(`EdgeFlag refresh received an invalid bundle: ${outcome.errors.join("; ")}`);
    }
    this.bundle = nextBundle as FlagBundle;
    this.etag = res.headers.get("etag");
    return { updated: true, status: res.status };
  }

  evaluate<T = unknown>(
    flagKey: string,
    context: EvaluationContext = {},
    defaultFallback?: T,
  ): EvaluationResult<T> {
    return evaluateFlag<T>(this.bundle, flagKey, context, defaultFallback);
  }

  getValue<T = unknown>(
    flagKey: string,
    context: EvaluationContext = {},
    defaultFallback?: T,
  ): T {
    return this.evaluate<T>(flagKey, context, defaultFallback).value;
  }

  isEnabled(flagKey: string, context: EvaluationContext = {}, defaultFallback = false): boolean {
    return Boolean(this.getValue(flagKey, context, defaultFallback));
  }

  getBundle(): FlagBundle {
    return this.bundle;
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
