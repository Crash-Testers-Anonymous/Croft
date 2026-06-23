/**
 * "2h 14m" / "45m" / "less than a minute" — shared by core's !uptime and the platform services'
 * !followage/!accountage handlers (packages/twitch/src/commands.ts,
 * packages/youtube/src/commands.ts), all of which answer a "how long" chat command. Skips a unit
 * entirely once it's zero (no "0h 5m"), and never shows seconds — that precision isn't useful
 * here and just adds noise.
 */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 || parts.length === 0) parts.push(`${minutes}m`);
  return parts.length > 0 && totalMinutes > 0 ? parts.join(' ') : 'less than a minute';
}
