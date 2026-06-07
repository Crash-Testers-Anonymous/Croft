import { pingDb } from '@streamtool/db';
import {
  createReadinessHandler,
  requireServiceToken,
  resolveServiceToken,
  type StreamEventSource,
} from '@streamtool/shared';
import express, { type Express } from 'express';
import type { ChatEngine } from './engines/index.js';
import * as repo from './repo.js';
import { generateOnly, type RespondDeps, respondWithMemory } from './respond.js';

const TEST_SOURCE: StreamEventSource = {
  userId: 'dashboard-test',
  username: 'dashboard-test',
  displayName: 'Dashboard Test',
};

export function createHttpApp(deps: RespondDeps, getEngine: () => ChatEngine | undefined): Express {
  const app = express();
  app.use(requireServiceToken(resolveServiceToken(), { serviceName: 'ai' }));
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ service: 'ai', status: 'ok' }));

  // Dependency-aware: fails (503) if Postgres or Redis is unreachable. The configured AI
  // provider (Ollama/OpenAI-compatible) is intentionally NOT checked here — it's an optional
  // external dependency (see GET /engine/status for its live health), and this service already
  // degrades gracefully without one (persona chat/commentary is disabled, REST API still works).
  app.get(
    '/ready',
    createReadinessHandler([
      { name: 'postgres', check: () => pingDb() },
      { name: 'redis', check: () => deps.publisher.ping() },
    ]),
  );

  app.get('/engine/status', async (_req, res) => {
    const engine = getEngine();
    if (!engine) {
      res.json({ configured: false });
      return;
    }
    const status = await engine.checkHealth();
    res.json({ configured: true, ...status });
  });

  // --- Persona CRUD ---

  app.get('/personas', async (_req, res) => {
    res.json(await repo.listPersonas(deps.db));
  });

  app.post('/personas', async (req, res) => {
    const persona = await repo.createPersona(deps.db, req.body);
    res.status(201).json(persona);
  });

  app.get('/personas/:id', async (req, res) => {
    const persona = await repo.getPersona(deps.db, Number(req.params.id));
    if (!persona) {
      res.status(404).end();
      return;
    }
    res.json(persona);
  });

  app.post('/personas/:id', async (req, res) => {
    const persona = await repo.updatePersona(deps.db, Number(req.params.id), req.body);
    if (!persona) {
      res.status(404).end();
      return;
    }
    res.json(persona);
  });

  app.delete('/personas/:id', async (req, res) => {
    await repo.deletePersona(deps.db, Number(req.params.id));
    res.status(204).end();
  });

  // --- Test prompt ---

  app.post('/personas/:id/test', async (req, res) => {
    const engine = getEngine();
    if (!engine) {
      res.status(503).json({
        error:
          'No AI provider is configured — set AI_PROVIDER/AI_BASE_URL (or OLLAMA_URL) and restart.',
      });
      return;
    }
    const persona = await repo.getPersona(deps.db, Number(req.params.id));
    if (!persona) {
      res.status(404).end();
      return;
    }
    const message = String(req.body.message ?? '');
    try {
      const text = req.body.scopeKey
        ? await respondWithMemory(
            deps,
            persona,
            message,
            req.body.source ?? TEST_SOURCE,
            String(req.body.scopeKey),
          )
        : await generateOnly(deps, persona, message);
      res.json({ text });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  // --- Memory viewer / clear ---

  app.get('/personas/:id/memory', async (req, res) => {
    res.json(await repo.listMemoryScopes(deps.db, Number(req.params.id)));
  });

  app.get('/personas/:id/memory/:scopeKey', async (req, res) => {
    const messages = await repo.loadMemory(deps.db, Number(req.params.id), req.params.scopeKey);
    res.json({ scopeKey: req.params.scopeKey, messages });
  });

  app.delete('/personas/:id/memory/:scopeKey', async (req, res) => {
    await repo.clearMemory(deps.db, Number(req.params.id), req.params.scopeKey);
    res.status(204).end();
  });

  app.delete('/personas/:id/memory', async (req, res) => {
    await repo.clearMemory(deps.db, Number(req.params.id));
    res.status(204).end();
  });

  return app;
}
