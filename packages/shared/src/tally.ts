/** Counts things too frequent to log one by one, and hands over the number once a minute. */
export function tally(report: (count: number) => void, everyMs = 60_000): () => void {
  let count = 0;
  return () => {
    if (count++ > 0) return;
    setTimeout(() => {
      report(count);
      count = 0;
    }, everyMs).unref();
  };
}
