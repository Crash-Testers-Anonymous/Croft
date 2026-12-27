/** How one follow or support reads on screen. Shared by the event list, labels and screens. */
window.formatMoney = (amount, unit) => {
  var value = Number(amount).toFixed(2);
  return /^\p{Sc}$/u.test(unit) ? `${unit}${value}` : `${value} ${unit}`;
};

window.describeSupport = (entry, unit) => {
  var n = entry.quantity;
  var money = window.formatMoney(entry.money, unit);
  return (
    {
      follow: { icon: '♥', text: 'followed' },
      sub: { icon: '★', text: 'subscribed' },
      gift_sub: { icon: '🎁', text: `gifted ${n} sub${n === 1 ? '' : 's'}` },
      bits: { icon: '◆', text: `${n} bits` },
      coins: { icon: '🎁', text: `${n} coins` },
      tip: { icon: '💰', text: money },
      superchat: { icon: '💬', text: money },
      raid: { icon: '⚑', text: `raided with ${n}` },
    }[entry.kind] || { icon: '•', text: '' }
  );
};
