// SPDX-License-Identifier: GPL-3.0-or-later
// What a route handler gets: the request, bindings, path params, and who is calling.
import type { Env } from './env';
import type { Rider, Staff } from './auth';
import { RuleError } from './errors';

export const MAX_JSON_BYTES = 64 * 1024;

export interface Ctx {
  req: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
  rider: Rider | null; // set for role 'rider'
  staff: Staff | null; // set for every staff role
  waitUntil(p: Promise<unknown>): void;
}

// Parses a JSON body: must be application/json and at most 64 KB. Anything else is 'Bad request.'
export async function readJson<T = Record<string, unknown>>(ctx: Ctx): Promise<T> {
  const type = ctx.req.headers.get('Content-Type') || '';
  if (!/^application\/json\b/i.test(type)) throw new RuleError(400, 'Bad request.');
  const declared = Number(ctx.req.headers.get('Content-Length') || 0);
  if (declared > MAX_JSON_BYTES) throw new RuleError(413, 'Request too large.');
  const buf = await ctx.req.arrayBuffer();
  if (buf.byteLength > MAX_JSON_BYTES) throw new RuleError(413, 'Request too large.');
  try {
    const data = JSON.parse(new TextDecoder().decode(buf));
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
    return data as T;
  } catch {
    throw new RuleError(400, 'Bad request.');
  }
}
