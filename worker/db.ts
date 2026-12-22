// SPDX-License-Identifier: GPL-3.0-or-later
// Small D1 helpers.

export type Row = Record<string, unknown>;

export function now(): string {
  return new Date().toISOString();
}

export async function first<T = Row>(db: D1Database, sql: string, ...args: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...args).first<T>()) ?? null;
}

export async function all<T = Row>(db: D1Database, sql: string, ...args: unknown[]): Promise<T[]> {
  const { results } = await db.prepare(sql).bind(...args).all<T>();
  return results;
}

// Runs one statement; returns the number of rows it changed.
export async function run(db: D1Database, sql: string, ...args: unknown[]): Promise<number> {
  const res = await db.prepare(sql).bind(...args).run();
  return res.meta.changes ?? 0;
}

// Runs statements in one transaction (a D1 batch is all or nothing).
export async function batch(db: D1Database, stmts: Array<[string, ...unknown[]]>): Promise<D1Result[]> {
  return db.batch(stmts.map(([sql, ...args]) => db.prepare(sql).bind(...args)));
}
