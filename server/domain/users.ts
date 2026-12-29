// 원장·직원 계정과 로그인 세션.

import type { DB } from "../db/index.ts";
import type { Me, Role, StaffMember } from "../../shared/types.ts";
import { hashPassword, randomToken, sha256, verifyPassword } from "../lib/crypto.ts";
import { normalizeLogin, validateLogin, validatePassword } from "./branches.ts";
import { AppError, type Deps } from "./deps.ts";

export interface UserRow {
  id: number;
  branch_id: number;
  role: Role;
  name: string;
  login: string;
  password_hash: string;
  color: string;
  does_service: number;
  active: number;
  is_operator: number;
  voice_token: string | null;
  created_at: string;
}

export const SESSION_DAYS = 30;
const DAY_MS = 86_400_000;

/** 직원 색. 예약표에서 누구 예약인지 구분한다. */
export const STAFF_COLORS = ["#c2410c", "#0f766e", "#7c3aed", "#be185d", "#1d4ed8", "#a16207"];

export function toMe(u: UserRow): Me {
  return { id: u.id, name: u.name, role: u.role, login: u.login, color: u.color, operator: !!u.is_operator };
}

export function toStaff(u: UserRow, withLogin: boolean): StaffMember {
  return {
    id: u.id,
    name: u.name,
    role: u.role,
    color: u.color,
    doesService: !!u.does_service,
    active: !!u.active,
    ...(withLogin ? { login: u.login } : {}),
  };
}

export function getUser(db: DB, id: number): UserRow | undefined {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
}

export function listUsers(db: DB, branchId: number): UserRow[] {
  return db.prepare("SELECT * FROM users WHERE branch_id = ? ORDER BY role = 'owner' DESC, id").all(branchId) as UserRow[];
}

// ---------------------------------------------------------------- 로그인

export async function login(deps: Deps, loginId: string, password: string): Promise<{ token: string; user: UserRow } | null> {
  const user = deps.db.prepare("SELECT * FROM users WHERE login = ? AND active = 1").get(normalizeLogin(loginId)) as
    | UserRow
    | undefined;
  if (!user) {
    // 없는 아이디도 같은 시간이 걸리게 해서 아이디가 있는지 알 수 없게 한다.
    await verifyPassword(password, "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
    return null;
  }
  if (!(await verifyPassword(password, user.password_hash))) return null;
  return { token: createSession(deps, user.id), user };
}

export function createSession(deps: Deps, userId: number): string {
  const token = randomToken(32);
  const expires = new Date(deps.now().getTime() + SESSION_DAYS * DAY_MS).toISOString();
  deps.db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)").run(sha256(token), userId, expires);
  return token;
}

/** 세션의 사용자. 만료가 15일 안 남았으면 연장하고 renewed=true. */
export function sessionUser(deps: Deps, token: string): { user: UserRow; renewed: boolean } | null {
  const id = sha256(token);
  const row = deps.db
    .prepare("SELECT s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?")
    .get(id) as (UserRow & { expires_at: string }) | undefined;
  if (!row) return null;
  const now = deps.now().getTime();
  if (new Date(row.expires_at).getTime() <= now || !row.active) {
    deps.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    return null;
  }
  let renewed = false;
  if (new Date(row.expires_at).getTime() - now < (SESSION_DAYS / 2) * DAY_MS) {
    deps.db.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?").run(new Date(now + SESSION_DAYS * DAY_MS).toISOString(), id);
    renewed = true;
  }
  const { expires_at: _, ...user } = row;
  return { user, renewed };
}

export function logout(deps: Deps, token: string): void {
  deps.db.prepare("DELETE FROM sessions WHERE id = ?").run(sha256(token));
}

/** 비밀번호가 바뀌거나 계정이 꺼지면 그 사람으로 들어올 수 있던 길(로그인, 시리 주소, 알림)을 모두 끊는다. 지금 쓰는 기기만 남길 수 있다. */
export function endAccess(db: DB, userId: number, keep: { sessionToken?: string; pushEndpoint?: string } = {}): void {
  db.transaction(() => {
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").run(userId, keep.sessionToken ? sha256(keep.sessionToken) : "");
    db.prepare("UPDATE users SET voice_token = NULL WHERE id = ?").run(userId);
    db.prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint != ?").run(userId, keep.pushEndpoint ?? "");
  })();
}

export async function changePassword(
  deps: Deps,
  user: UserRow,
  current: string,
  next: string,
  keep: { sessionToken?: string; pushEndpoint?: string },
): Promise<void> {
  if (!(await verifyPassword(current, user.password_hash))) throw new AppError(400, "지금 비밀번호가 맞지 않아요.");
  const err = validatePassword(next);
  if (err) throw new AppError(400, err);
  deps.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(await hashPassword(next), user.id);
  endAccess(deps.db, user.id, keep);
}

/** 관리 명령(npm run admin)에서 비밀번호를 잊은 원장의 비밀번호를 바꾼다. 로그인과 시리 주소는 모두 끊는다. */
export async function resetPassword(db: DB, loginId: string, next: string): Promise<boolean> {
  const user = db.prepare("SELECT id FROM users WHERE login = ?").get(normalizeLogin(loginId)) as { id: number } | undefined;
  if (!user) return false;
  const err = validatePassword(next);
  if (err) throw new Error(err);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(await hashPassword(next), user.id);
  endAccess(db, user.id);
  return true;
}

// ---------------------------------------------------------------- 직원 관리 (원장만)

export interface StaffInput {
  name: string;
  login: string;
  password: string;
  color?: string;
  doesService?: boolean;
}

export async function createStaff(deps: Deps, branchId: number, input: StaffInput): Promise<UserRow> {
  const name = input.name.trim();
  if (!name || name.length > 20) throw new AppError(400, "이름은 1~20자로 해 주세요.");
  const loginId = normalizeLogin(input.login);
  const err = validateLogin(loginId) ?? validatePassword(input.password);
  if (err) throw new AppError(400, err);
  if (deps.db.prepare("SELECT 1 FROM users WHERE login = ?").get(loginId)) throw new AppError(409, "이미 쓰고 있는 아이디예요.");
  const count = (deps.db.prepare("SELECT COUNT(*) AS n FROM users WHERE branch_id = ?").get(branchId) as { n: number }).n;
  const color = input.color && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : STAFF_COLORS[count % STAFF_COLORS.length];
  const id = Number(
    deps.db
      .prepare("INSERT INTO users (branch_id, role, name, login, password_hash, color, does_service) VALUES (?, 'staff', ?, ?, ?, ?, ?)")
      .run(branchId, name, loginId, await hashPassword(input.password), color, input.doesService === false ? 0 : 1).lastInsertRowid,
  );
  deps.events.bump(branchId);
  return getUser(deps.db, id)!;
}

export interface StaffPatch {
  name?: string;
  color?: string;
  doesService?: boolean;
  active?: boolean;
  password?: string;
}

export async function updateStaff(deps: Deps, actor: UserRow, id: number, p: StaffPatch, keep: { sessionToken?: string } = {}): Promise<UserRow> {
  const target = getUser(deps.db, id);
  if (!target || target.branch_id !== actor.branch_id) throw new AppError(404, "없는 직원이에요.");
  const sets: string[] = [];
  const vals: (string | number)[] = [];
  if (p.name !== undefined) {
    const n = p.name.trim();
    if (!n || n.length > 20) throw new AppError(400, "이름은 1~20자로 해 주세요.");
    sets.push("name = ?");
    vals.push(n);
  }
  if (p.color !== undefined) {
    if (!/^#[0-9a-f]{6}$/i.test(p.color)) throw new AppError(400, "색이 올바르지 않아요.");
    sets.push("color = ?");
    vals.push(p.color);
  }
  if (p.doesService !== undefined) {
    sets.push("does_service = ?");
    vals.push(p.doesService ? 1 : 0);
  }
  if (p.active !== undefined) {
    if (target.id === actor.id && !p.active) throw new AppError(400, "내 계정은 끌 수 없어요.");
    sets.push("active = ?");
    vals.push(p.active ? 1 : 0);
  }
  if (p.password !== undefined) {
    const err = validatePassword(p.password);
    if (err) throw new AppError(400, err);
    sets.push("password_hash = ?");
    vals.push(await hashPassword(p.password));
  }
  if (sets.length) {
    deps.db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
    if (p.active === false || p.password !== undefined) {
      endAccess(deps.db, id, id === actor.id ? keep : {});
    }
    deps.events.bump(actor.branch_id);
  }
  return getUser(deps.db, id)!;
}
