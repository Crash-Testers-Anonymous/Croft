/** Thin wrapper so both generic integrations share one JSONPath extraction helper. */
import { JSONPath } from 'jsonpath-plus';

/** Returns the first match for `path` in `json`, or undefined if nothing matched. */
export function extractJsonPath(json: unknown, path: string): unknown {
  const results = JSONPath({ path, json: json as object, wrap: true }) as unknown[];
  return results.length > 0 ? results[0] : undefined;
}
