import {zValidator} from '@hono/zod-validator';
import {Hono} from 'hono';
import {historyQuery, loadHistory} from '../services/history';

export const historyRoutes = new Hono();
historyRoutes.get('/history', zValidator('query', historyQuery), async (c) =>
  c.json(await loadHistory(c.get('userId'), c.req.valid('query'))),
);
