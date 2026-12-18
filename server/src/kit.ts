/** Shared types and helpers for the route modules (app.ts, social.ts, admin.ts). */
import crypto from 'node:crypto';
import type http from 'node:http';
import type { ServerConfig } from './config';
import type { Db } from './db';
import type { Storage } from './storage';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export type Row = Record<string, any>;
export interface Ctx {
  req: http.IncomingMessage; res: http.ServerResponse; url: URL; params: string[];
  account?: Row; token?: string;
}
export type Handler = (c: Ctx) => Promise<unknown> | unknown;
export type AuthMode = 'none' | 'optional' | 'user' | 'admin';

export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const newId = (n = 12) => crypto.randomBytes(n).toString('base64url');
export const DAY = 86_400_000;
export const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const dayStart = (key: string) => Date.parse(key + 'T00:00:00.000Z');

/** Everything a route module needs from the app. */
export interface AppCtx {
  config: ServerConfig; db: Db; storage: Storage; now: () => number;
  q: { get(sql: string, ...a: any[]): Row | undefined; all(sql: string, ...a: any[]): Row[]; run(sql: string, ...a: any[]): { changes: number | bigint } };
  add(method: string, path: string, auth: AuthMode, handler: Handler): void;
  limit(key: string, max: number, windowMs: number): void;
  readJson(req: http.IncomingMessage, max?: number): Promise<Row>;
  exact(body: Row, allowed: string[], required?: string[]): void;
  str(v: unknown, name: string, max: number, min?: number): string;
  audit(actor: string | null, type: string, target: string, action: string, reason?: string): void;
  viewable(clip: Row | undefined, viewerId?: string): Row | undefined;
  clipView(clip: Row, viewerId?: string): Row;
  ownerName(id: string): string;
  purgeClip(id: string, how?: { removed?: string }): void;
  htmlOut(res: http.ServerResponse, status: number, body: string, extra?: Record<string, string>): void;
  /** SQL fragment + params that hide accounts blocked either way from `viewerId`. */
  blockFilter(col: string, viewerId?: string): { sql: string; params: string[] };
  /** Real client address (see app.ts: forwarded headers only from a loopback proxy). */
  clientIp(req: http.IncomingMessage): string;
  rules: import('../../src/shared/community').CotdRules;
}
