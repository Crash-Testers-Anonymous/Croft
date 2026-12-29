import { expect, it } from 'vitest';
import { cronDue, isCron } from './cron.js';

const at = (iso: string) => new Date(iso);

it('is due once per scheduled time', () => {
  const noon = '0 12 * * *';
  expect(cronDue(noon, at('2027-01-05T11:59:55Z'), at('2027-01-05T11:59:59Z'))).toBe(false);
  expect(cronDue(noon, at('2027-01-05T11:59:55Z'), at('2027-01-05T12:00:01Z'))).toBe(true);
  // It ran at 12:00:01, so the next poll leaves it alone.
  expect(cronDue(noon, at('2027-01-05T12:00:01Z'), at('2027-01-05T12:00:06Z'))).toBe(false);
});

it('follows the time zone in front of it, through daylight saving', () => {
  const six = 'CRON_TZ=America/Los_Angeles 0 18 * * *';
  expect(cronDue(six, at('2027-01-05T01:59:00Z'), at('2027-01-05T02:00:01Z'))).toBe(true);
  expect(cronDue(six, at('2027-07-05T00:59:00Z'), at('2027-07-05T01:00:01Z'))).toBe(true);
  expect(cronDue(six, at('2027-07-05T01:59:00Z'), at('2027-07-05T02:00:01Z'))).toBe(false);
});

it('knows a usable expression', () => {
  expect(isCron('*/5 * * * *')).toBe(true);
  expect(isCron('CRON_TZ=Europe/Amsterdam 0 9 * * 1')).toBe(true);
  for (const bad of ['', 'every day', '61 * * * *', '* * * * * *', 'CRON_TZ=Mars/Base 0 9 * * *']) {
    expect(isCron(bad), bad).toBe(false);
  }
});
