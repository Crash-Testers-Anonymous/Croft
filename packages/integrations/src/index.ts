import { createServer } from 'node:http';
import { STREAM_EVENTS_CHANNEL } from '@streamtool/shared';

const PORT = Number(process.env.PORT ?? 4004);

// Skeleton health server for the integrations service. Real logic lands in its
// own Vikunja phase — see the project's task list for the full spec.
const server = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        service: 'integrations',
        status: 'ok',
        eventsChannel: STREAM_EVENTS_CHANNEL,
      }),
    );
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(PORT, () => {
  console.log(`[integrations] listening on :${PORT}`);
});
