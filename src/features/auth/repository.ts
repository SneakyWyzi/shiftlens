import { createHash, randomBytes, randomUUID } from "node:crypto";
import { openDatabase } from "../../lib/database.ts";
import { inTransaction } from "../downtime-decisions/migrations.ts";
import { normalizeUsername, validUsername, hashPassword, verifyPassword } from "./passwords.ts";
import { ROLES } from "./permissions.ts";
import type { Role, UserIdentity } from "./permissions.ts";

const SESSION_AGE_MS = 8 * 60 * 60 * 1000;
export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

type Credentials = UserIdentity & { passwordHash: string; enabled: boolean };

function identity(row: Record<string, unknown>): UserIdentity {
  return { id: String(row.id), displayName: String(row.display_name), role: row.role as Role };
}

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function openAuthRepository(path: string, clock = Date.now) {
  const database = openDatabase(path);
  const account = database.prepare("SELECT id, display_name, password_hash, role, enabled FROM users WHERE username = ?");
  const list = database.prepare("SELECT id, username, display_name, role, enabled FROM users ORDER BY username");
  const insertUser = database.prepare(`
    INSERT INTO users (id, username, display_name, password_hash, role, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)
  `);
  const activeAdmin = database.prepare("SELECT 1 FROM users WHERE id = ? AND password_hash = ? AND enabled = 1 AND role = 'admin'");
  const adminCount = database.prepare("SELECT COUNT(*) AS count FROM users WHERE enabled = 1 AND role = 'admin'");
  const userCount = database.prepare("SELECT COUNT(*) AS count FROM users");
  const disable = database.prepare("UPDATE users SET enabled = 0 WHERE id = ?");
  const reset = database.prepare("UPDATE users SET password_hash = ? WHERE id = ?");
  const changeRole = database.prepare("UPDATE users SET role = ? WHERE id = ?");
  const addSession = database.prepare(`
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
    SELECT ?, id, ?, ? FROM users WHERE id = ? AND password_hash = ? AND enabled = 1
  `);
  const session = database.prepare(`
    SELECT users.id, display_name, role FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires_at > ? AND enabled = 1
  `);
  const deleteToken = database.prepare("DELETE FROM sessions WHERE token_hash = ?");
  const deleteUserSessions = database.prepare("DELETE FROM sessions WHERE user_id = ?");
  const pruneExpired = database.prepare("DELETE FROM sessions WHERE expires_at <= ?");
  const securityEvent = database.prepare(`
    INSERT INTO security_events (id, event_type, actor_id, target_user_id, created_at) VALUES (?, ?, ?, ?, ?)
  `);

  function timestamp() {
    return new Date(clock()).toISOString();
  }

  function getCredentials(username: string): Credentials | null {
    const row = account.get(normalizeUsername(username));
    return row ? { ...identity(row), passwordHash: String(row.password_hash), enabled: row.enabled === 1 } : null;
  }

  function getSession(token: string | null) {
    if (!token || !SESSION_TOKEN_PATTERN.test(token)) return null;
    const row = session.get(digest(token), clock());
    return row ? identity(row) : null;
  }

  function ensureAdministrator(actor: Credentials) {
    if (!activeAdmin.get(actor.id, actor.passwordHash)) throw new Error("Требуются права администратора.");
  }

  function record(event: string, actorId: string | null, targetId: string | null = null) {
    securityEvent.run(randomUUID(), event, actorId, targetId, timestamp());
  }

  async function createUser(username: string, displayName: string, role: Role, password: string, actor?: Credentials) {
    const name = normalizeUsername(username);
    const label = displayName.trim();
    if (!validUsername(name)) throw new Error("Имя пользователя должно содержать 3–48 латинских букв, цифр, точек, дефисов или подчёркиваний.");
    if (!label || label.length > 80 || /[\u0000-\u001f\u007f]/u.test(label) || !ROLES.includes(role)) {
      throw new Error("Проверьте имя сотрудника и роль.");
    }
    const hash = await hashPassword(password);
    const id = randomUUID();
    return inTransaction(database, () => {
      if (actor) ensureAdministrator(actor);
      else if (role !== "admin" || Number(userCount.get()?.count) !== 0) throw new Error("Первичный администратор уже настроен.");
      if (getCredentials(name)) throw new Error("Это имя пользователя уже занято.");
      insertUser.run(id, name, label, hash, role, timestamp());
      record(actor ? "user_created" : "user_bootstrapped", actor?.id ?? null, id);
      return { id, displayName: label, role };
    });
  }

  function changeAccount(actor: Credentials, username: string, operation: "user_disabled" | "password_reset" | "role_changed", value?: string) {
    inTransaction(database, () => {
      ensureAdministrator(actor);
      const user = getCredentials(username);
      if (!user) throw new Error("Учётная запись не найдена.");
      if ((operation === "user_disabled" && !user.enabled) || (operation === "role_changed" && user.role === value)) return;
      if (operation !== "password_reset" && user.enabled && user.role === "admin" && Number(adminCount.get()?.count) === 1) {
        throw new Error("Последнего активного администратора нельзя отключить или сменить ему роль.");
      }
      if (operation === "user_disabled") disable.run(user.id);
      if (operation === "password_reset") reset.run(value!, user.id);
      if (operation === "role_changed") changeRole.run(value!, user.id);
      deleteUserSessions.run(user.id);
      record(operation, actor.id, user.id);
    });
  }

  return {
    close: () => database.close(),
    createUser,
    getSession,
    async authenticateAdministrator(username: string, password: string) {
      const user = getCredentials(username);
      const valid = await verifyPassword(password, user?.passwordHash);
      return valid && user?.enabled && user.role === "admin" ? user : null;
    },
    listUsers(actor: Credentials) {
      ensureAdministrator(actor);
      return list.all().map((row) => ({ ...identity(row), username: String(row.username), enabled: row.enabled === 1 }));
    },
    disableUser: (actor: Credentials, username: string) => changeAccount(actor, username, "user_disabled"),
    async resetPassword(actor: Credentials, username: string, password: string) {
      changeAccount(actor, username, "password_reset", await hashPassword(password));
    },
    setRole(actor: Credentials, username: string, role: Role) {
      if (!ROLES.includes(role)) throw new Error("Неизвестная роль.");
      changeAccount(actor, username, "role_changed", role);
    },
    async login(username: string, password: string, previousToken: string | null) {
      const user = getCredentials(username);
      const verified = await verifyPassword(password, user?.passwordHash);
      if (!verified || !user?.enabled) {
        record("login_rejected", null, user?.id ?? null);
        return null;
      }
      const token = randomBytes(32).toString("base64url");
      const now = clock();
      return inTransaction(database, () => {
        pruneExpired.run(now);
        const expiresAt = now + SESSION_AGE_MS;
        if (!addSession.run(digest(token), now, expiresAt, user.id, user.passwordHash).changes) return null;
        if (previousToken && SESSION_TOKEN_PATTERN.test(previousToken)) deleteToken.run(digest(previousToken));
        record("login", user.id);
        return { token, expiresAt };
      });
    },
    logout(token: string | null) {
      if (!token || !SESSION_TOKEN_PATTERN.test(token)) return;
      inTransaction(database, () => {
        const user = getSession(token);
        deleteToken.run(digest(token));
        if (user) record("logout", user.id);
      });
    },
  };
}

export type AuthRepository = ReturnType<typeof openAuthRepository>;
