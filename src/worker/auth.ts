// Built-in sign-in: email + password (PBKDF2-SHA256), HttpOnly session cookie.

import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { canEdit, canVerify, isAdmin, type Role } from "../shared/constants";
import type { SessionUser } from "../shared/types";
import type { AppBindings } from "./env";
import { first, run } from "./db";

const COOKIE = "pg1lt_session";
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 100_000; // Workers' WebCrypto caps PBKDF2 at 100k iterations.

function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iter, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2" || !iter || !salt || !hash) return false;
  const actual = new Uint8Array(await pbkdf2(password, unb64(salt), Number(iter)));
  const expected = unb64(hash);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

export function validatePassword(password: unknown): string | null {
  if (typeof password !== "string" || password.length < 10) return "Password must be at least 10 characters.";
  return null;
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(c: Context<AppBindings>, userId: number): Promise<void> {
  const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (ch) =>
    ch === "+" ? "-" : ch === "/" ? "_" : "",
  );
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await run(
    c.env.DB,
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
    await sha256Hex(token),
    userId,
    expires.toISOString(),
  );
  await run(c.env.DB, "UPDATE users SET last_login_at = datetime('now') WHERE id = ?", userId);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    expires,
  });
}

export async function destroySession(c: Context<AppBindings>): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (token) await run(c.env.DB, "DELETE FROM sessions WHERE token_hash = ?", await sha256Hex(token));
  deleteCookie(c, COOKIE, { path: "/" });
}

export async function sessionUser(c: Context<AppBindings>): Promise<SessionUser | null> {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const row = await first<{
    id: number;
    email: string;
    name: string;
    role: Role;
    must_change_password: number;
    disabled: number;
    expires_at: string;
  }>(
    c.env.DB,
    `SELECT u.id, u.email, u.name, u.role, u.must_change_password, u.disabled, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    await sha256Hex(token),
  );
  if (!row || row.disabled || new Date(row.expires_at) < new Date()) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    must_change_password: !!row.must_change_password,
  };
}

/** Requires a signed-in user. Mutating requests must also carry X-Requested-With (CSRF guard). */
export const requireUser: MiddlewareHandler<AppBindings> = async (c, next) => {
  const user = await sessionUser(c);
  if (!user) return c.json({ error: "Not signed in" }, 401);
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("X-Requested-With") !== "fetch") {
    return c.json({ error: "Missing X-Requested-With header" }, 403);
  }
  // A temporary password set by an admin must be replaced before anything else.
  if (user.must_change_password && !new URL(c.req.url).pathname.startsWith("/api/auth/")) {
    return c.json({ error: "Choose a new password first (Settings → change password)." }, 403);
  }
  c.set("user", user);
  await next();
};

export function requireRole(check: (role: Role) => boolean, what: string): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    if (!check(c.get("user").role)) return c.json({ error: `Your role cannot ${what}.` }, 403);
    await next();
  };
}

export const requireEditor = requireRole(canEdit, "edit tracker data");
export const requireVerifier = requireRole(canVerify, "mark items Verified");
export const requireAdmin = requireRole(isAdmin, "do this (admins only)");

export function actorName(user: SessionUser): string {
  return user.name || user.email;
}
