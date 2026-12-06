import { Hono } from "hono";
import { ROLES, type Role } from "../../shared/constants";
import {
  actorName,
  createSession,
  destroySession,
  hashPassword,
  requireAdmin,
  requireUser,
  sessionUser,
  validatePassword,
  verifyPassword,
} from "../auth";
import { all, audit, first, run } from "../db";
import type { AppBindings } from "../env";
import { bad, HttpError, jsonBody, str } from "../http";

export const authRoutes = new Hono<AppBindings>();

authRoutes.get("/me", async (c) => {
  const user = await sessionUser(c);
  const count = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM users");
  return c.json({ user, needsSetup: (count?.n ?? 0) === 0 });
});

/** First run only: create the first admin account. */
authRoutes.post("/setup", async (c) => {
  if (c.req.header("X-Requested-With") !== "fetch") return c.json({ error: "Missing X-Requested-With header" }, 403);
  const count = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM users");
  if ((count?.n ?? 0) > 0) throw new HttpError(409, "Setup is already complete. Sign in instead.");
  const body = await jsonBody<{ email?: string; name?: string; password?: string; setup_code?: string }>(c);
  // Optional SETUP_CODE secret: stops anyone else claiming the first admin account on a fresh deployment.
  if (c.env.SETUP_CODE && String(body.setup_code ?? "").trim() !== c.env.SETUP_CODE) {
    throw new HttpError(403, "The setup code is missing or wrong. It is the SETUP_CODE secret set when the app was deployed.");
  }
  const email = str(body.email)?.toLowerCase();
  if (!email || !email.includes("@")) throw bad("Enter a valid email.");
  const pwErr = validatePassword(body.password);
  if (pwErr) throw bad(pwErr);
  const res = await run(
    c.env.DB,
    "INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, 'admin', ?)",
    email,
    str(body.name) ?? "",
    await hashPassword(body.password!),
  );
  await createSession(c, Number(res.meta.last_row_id));
  return c.json({ ok: true });
});

authRoutes.post("/login", async (c) => {
  if (c.req.header("X-Requested-With") !== "fetch") return c.json({ error: "Missing X-Requested-With header" }, 403);
  const body = await jsonBody<{ email?: string; password?: string }>(c);
  const email = str(body.email)?.toLowerCase() ?? "";
  const user = await first<{ id: number; password_hash: string; disabled: number }>(
    c.env.DB,
    "SELECT id, password_hash, disabled FROM users WHERE email = ?",
    email,
  );
  // Always run a hash so response time does not reveal whether the email exists.
  const ok = await verifyPassword(String(body.password ?? ""), user?.password_hash ?? "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAA");
  if (!user || !ok || user.disabled) throw new HttpError(401, "Email or password is incorrect.");
  await createSession(c, user.id);
  return c.json({ ok: true });
});

authRoutes.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

authRoutes.post("/change-password", requireUser, async (c) => {
  const user = c.get("user");
  const body = await jsonBody<{ current?: string; next?: string }>(c);
  const row = await first<{ password_hash: string }>(c.env.DB, "SELECT password_hash FROM users WHERE id = ?", user.id);
  if (!row || !(await verifyPassword(String(body.current ?? ""), row.password_hash))) {
    throw new HttpError(401, "Current password is incorrect.");
  }
  const pwErr = validatePassword(body.next);
  if (pwErr) throw bad(pwErr);
  await run(c.env.DB, "UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?", await hashPassword(body.next!), user.id);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------------- user admin
export const userRoutes = new Hono<AppBindings>();
userRoutes.use("*", requireUser, requireAdmin);

userRoutes.get("/", async (c) => {
  const users = await all(
    c.env.DB,
    "SELECT id, email, name, role, disabled, must_change_password, created_at, last_login_at FROM users ORDER BY email",
  );
  return c.json({ users });
});

userRoutes.post("/", async (c) => {
  const body = await jsonBody<{ email?: string; name?: string; role?: Role; password?: string }>(c);
  const email = str(body.email)?.toLowerCase();
  if (!email || !email.includes("@")) throw bad("Enter a valid email.");
  if (!body.role || !ROLES.includes(body.role)) throw bad("Choose a role.");
  const pwErr = validatePassword(body.password);
  if (pwErr) throw bad(pwErr);
  const exists = await first(c.env.DB, "SELECT id FROM users WHERE email = ?", email);
  if (exists) throw new HttpError(409, "A user with that email already exists.");
  await run(
    c.env.DB,
    "INSERT INTO users (email, name, role, password_hash, must_change_password) VALUES (?, ?, ?, ?, 1)",
    email,
    str(body.name) ?? "",
    body.role,
    await hashPassword(body.password!),
  );
  await audit(c.env.DB, [
    { actor: actorName(c.get("user")), actor_type: "user", entity: "users", entity_id: email, store_id: null, field: "role", new_value: body.role, note: "User created" },
  ]);
  return c.json({ ok: true });
});

userRoutes.patch("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const me = c.get("user");
  const body = await jsonBody<{ name?: string; role?: Role; disabled?: boolean; password?: string }>(c);
  const target = await first<{ id: number; role: Role; email: string }>(c.env.DB, "SELECT id, role, email FROM users WHERE id = ?", id);
  if (!target) throw new HttpError(404, "User not found.");
  if (id === me.id && (body.disabled || (body.role && body.role !== "admin"))) {
    throw bad("You cannot disable your own account or remove your own admin role.");
  }
  if (body.role !== undefined) {
    if (!ROLES.includes(body.role)) throw bad("Unknown role.");
    await run(c.env.DB, "UPDATE users SET role = ? WHERE id = ?", body.role, id);
  }
  if (body.name !== undefined) await run(c.env.DB, "UPDATE users SET name = ? WHERE id = ?", str(body.name) ?? "", id);
  if (body.disabled !== undefined) {
    await run(c.env.DB, "UPDATE users SET disabled = ? WHERE id = ?", body.disabled ? 1 : 0, id);
    if (body.disabled) await run(c.env.DB, "DELETE FROM sessions WHERE user_id = ?", id);
  }
  if (body.password) {
    const pwErr = validatePassword(body.password);
    if (pwErr) throw bad(pwErr);
    await run(c.env.DB, "UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?", await hashPassword(body.password), id);
    await run(c.env.DB, "DELETE FROM sessions WHERE user_id = ?", id);
  }
  await audit(c.env.DB, [
    { actor: actorName(me), actor_type: "user", entity: "users", entity_id: target.email, store_id: null, field: null, new_value: { ...body, password: body.password ? "(reset)" : undefined }, note: "User updated" },
  ]);
  return c.json({ ok: true });
});
