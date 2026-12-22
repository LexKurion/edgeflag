/**
 * Pure deterministic FNV-1a 32-bit hash returning a bucket in [0, 9999].
 * Zero runtime-specific imports — works identically in Node.js, browsers, and Cloudflare Workers.
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function computeBucket(flagKey: string, stickyKey: string): number {
  return fnv1a32(`${flagKey}:${stickyKey}`) % 10_000;
}
