// SPDX-License-Identifier: GPL-3.0-or-later
// RuleError and the JSON replies (SPEC 5.1).

// Thrown anywhere in a handler; becomes { error: message } with that status.
export class RuleError extends Error {
  status: number;
  extra?: Record<string, unknown>;
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const API_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...API_HEADERS, ...headers } });
}

export function errorJson(status: number, message: string, extra?: Record<string, unknown>): Response {
  return json({ error: message, ...(extra || {}) }, status);
}

// Messages our own triggers raise. Only these reach the page as is; anything else from the
// database becomes a plain message, so no SQL text is ever shown.
const TRIGGER_MESSAGES = [
  'Cannot change a claim from this status. Revert it to pending first.',
  'Claim evidence cannot be edited. Deny it and add a new claim instead.',
];

export type ConstraintKind = 'unique' | 'foreign_key' | 'check' | 'trigger' | null;

export function constraintKind(err: unknown): ConstraintKind {
  const msg = err instanceof Error ? err.message : String(err);
  if (/UNIQUE constraint failed/i.test(msg)) return 'unique';
  if (/FOREIGN KEY constraint failed/i.test(msg)) return 'foreign_key';
  if (/(CHECK|NOT NULL) constraint failed/i.test(msg)) return 'check';
  if (TRIGGER_MESSAGES.some((m) => msg.includes(m))) return 'trigger';
  if (/SQLITE_CONSTRAINT/i.test(msg)) return 'check';
  return null;
}

// Is this a unique-index conflict on the given index or column (for example 'claims.client_id')?
export function isUniqueOn(err: unknown, what: string): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return constraintKind(err) === 'unique' && msg.includes(what);
}

export function errorReply(err: unknown): Response {
  if (err instanceof RuleError) return errorJson(err.status, err.message, err.extra);
  switch (constraintKind(err)) {
    case 'unique':
      return errorJson(400, 'That is already used.');
    case 'foreign_key':
      return errorJson(400, 'That is still in use.');
    case 'trigger': {
      const msg = err instanceof Error ? err.message : String(err);
      return errorJson(400, TRIGGER_MESSAGES.find((m) => msg.includes(m)) as string);
    }
    case 'check':
      return errorJson(400, 'That value is not allowed.');
  }
  console.error('Unexpected error:', err instanceof Error ? err.stack || err.message : err);
  return errorJson(500, 'Something went wrong on the server. Try again.');
}
