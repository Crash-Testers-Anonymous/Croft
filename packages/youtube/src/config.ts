export const PORT = Number(process.env.PORT ?? 4002);

/** Default Live Chat poll interval. YouTube's own response also carries a recommended
 * pollingIntervalMillis which the poller takes the max of against this floor. */
export const POLL_INTERVAL_MS_DEFAULT = Number(process.env.YOUTUBE_POLL_INTERVAL_MS ?? 5000);

/** Ceiling for the adaptive backoff applied when the API reports quota/rate warnings. */
export const POLL_INTERVAL_MS_MAX = Number(process.env.YOUTUBE_POLL_INTERVAL_MAX_MS ?? 60_000);

export const COMMAND_PREFIX = process.env.YOUTUBE_COMMAND_PREFIX ?? '!';

/** Empirically-observed safe floor for YouTube Live Chat sends per account (undocumented). */
export const CHAT_SEND_MIN_INTERVAL_MS = Number(
  process.env.YOUTUBE_CHAT_SEND_MIN_INTERVAL_MS ?? 2500,
);

/** Burst allowance for the chat.send token bucket. */
export const CHAT_SEND_BUCKET_CAPACITY = Number(process.env.YOUTUBE_CHAT_SEND_BUCKET_CAPACITY ?? 2);
