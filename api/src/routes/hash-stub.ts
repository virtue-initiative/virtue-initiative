import { Hono } from 'hono';
import { Env, Variables } from '../types/bindings';

const hashStub = new Hono<{ Bindings: Env; Variables: Variables }>();

// API-076: clients before 0.1.11 post a hash of every event here and stall on any answer but
// 200. It reads nothing from the request, so there is
// nothing to check, store or get wrong.
hashStub.post('/', (c) => c.body(null, 200));

export default hashStub;
