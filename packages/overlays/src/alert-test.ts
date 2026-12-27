/** Sample payloads for the dashboard's Test buttons, shaped like the real events. */
export function testAlert(eventType: string, amount: number, variantId: number | null, unit = '') {
  const n = amount > 0 ? amount : 0;
  const gifts: Record<string, Record<string, unknown>> = {
    memberships: { giftCount: n || 5 },
    money: { amount: n || 5, currency: 'USD', item: 'Test item' },
  };
  const samples: Record<string, Record<string, unknown>> = {
    subscribe: { tier: String((n || 1) * 1000) },
    'subscribe.gift': { total: n || 5 },
    'subscribe.milestone': { cumulativeMonths: n || 12, message: 'Still here!' },
    cheer: { bits: n || 100, message: 'Test cheer!' },
    superchat: {
      amountMicros: String((n || 5) * 1_000_000),
      amountDisplay: `$${n || 5}.00`,
      comment: 'Test Super Chat!',
    },
    gift: gifts[unit] ?? { diamondCount: n || 100, repeatCount: 1, giftName: 'Rose' },
    donation: { amount: n || 5, currency: 'USD', message: 'Test donation!' },
    raid: { viewers: n || 25 },
  };
  return {
    type: eventType,
    data: { ...samples[eventType], test: true, testName: 'TestViewer', variantId },
  };
}
