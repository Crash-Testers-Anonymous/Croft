/**
 * Example client for docs/develop/game-mod-protocol.md. Needs Node 22 or newer, no packages:
 *   CROFT_URL=ws://localhost:4007 CROFT_TOKEN=... node game-mod.mjs
 * It only prints what a real mod would do in the game.
 */
const url = `${process.env.CROFT_URL ?? 'ws://localhost:4007'}/overlays/game-link`;
const running = new Map(); // request -> effect

const effects = [
  {
    key: 'low_gravity',
    name: 'Low gravity',
    description: 'Everything floats.',
    kind: 'good',
    seconds: 20,
  },
  {
    key: 'spawn_ball',
    name: 'Spawn ball',
    description: 'A ball falls from the sky.',
    kind: 'neutral',
    seconds: 0,
    params: [
      { name: 'size', label: 'Size', type: 'choice', options: ['small', 'big'], default: 'small' },
    ],
  },
];

function handle(message) {
  switch (message.type) {
    case 'start':
      if (!effects.some((e) => e.key === message.effect)) return 'unknown effect';
      console.log(`start ${message.effect}`, message.values, `${message.seconds}s`);
      if (message.seconds > 0) running.set(message.request, message.effect);
      return null;
    case 'stop':
      // Also fine when it is already over: Croft repeats this until we say ok.
      console.log(`stop ${running.get(message.request) ?? '(was not running)'}`);
      running.delete(message.request);
      return null;
    case 'check':
      return null;
    default:
      return 'unknown message';
  }
}

function connect() {
  const socket = new WebSocket(url);
  const send = (message) => socket.send(JSON.stringify(message));
  socket.onopen = () =>
    send({
      type: 'hello',
      protocol: 1,
      token: process.env.CROFT_TOKEN,
      name: 'Example mod',
      effects,
    });
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.type === 'welcome') return console.log(`connected to ${message.game}`);
    const error = handle(message);
    send({ type: 'result', id: message.id, ok: !error, ...(error ? { error } : {}) });
  };
  socket.onclose = ({ code, reason }) => {
    console.log(`closed: ${code} ${reason}`);
    if (code !== 4000 && code !== 4001) setTimeout(connect, 5000);
  };
}
connect();
