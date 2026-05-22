/** Thin wrapper so both generic integrations share one JSONPath extraction helper. */
import { JSONPath } from 'jsonpath-plus';

/**
 * Returns the first match for `path` in `json`, or undefined if nothing
 * matched. `eval: false` is load-bearing, not defensive boilerplate: `path`
 * is streamer-supplied config (generic WS/HTTP integration mappings), and
 * JSONPath's filter/script syntax (`$..[?(...)]`) otherwise evaluates
 * arbitrary JS in this process (this option was named `preventEval` in
 * older jsonpath-plus versions).
 */
export function extractJsonPath(json: unknown, path: string): unknown {
  const results = JSONPath({ path, json: json as object, wrap: true, eval: false }) as unknown[];
  return results.length > 0 ? results[0] : undefined;
}
