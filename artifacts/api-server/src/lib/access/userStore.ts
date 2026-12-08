import { randomInt } from 'node:crypto';
import { withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { normaliseAccess, type StaffAccess } from './staffAccess';

/** Staff logins only. Nothing here can read, change or switch off a full (Director's) login. */

export interface StaffLogin {
  id: number; name: string; email: string; isActive: boolean; mustChangePassword: boolean;
  access: StaffAccess; lastLoginAt: string | null;
}

const LETTERS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const temporaryPassword = (): string => Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

export const MIN_PASSWORD = 10;
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (Buffer.byteLength(password) > 72) return 'Use a shorter password (72 characters at most).';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use both letters and numbers.';
  return null;
}

export async function listStaffLogins(q: Queryable): Promise<StaffLogin[]> {
  const { rows } = await q.query<{ id: number; name: string; email: string; is_active: boolean; must_change_password: boolean; access: unknown; last_login: string | null }>(
    `select u.id, u.name, u.email, u.is_active, s.must_change_password, s.access,
            to_char(u.last_login_at at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM') as last_login
       from staff_access s join users u on u.id = s.user_id order by u.name, u.id`,
  );
  return rows.map(r => ({
    id: r.id, name: r.name, email: r.email, isActive: r.is_active, mustChangePassword: r.must_change_password,
    access: normaliseAccess(r.access), lastLoginAt: r.last_login,
  }));
}

/** The login, its limits and its attendance role are saved together, so a login without limits can never exist. */
export async function createStaffLogin(
  pool: PoolLike, input: { name: string; email: string; passwordHash: string; access: StaffAccess; createdBy: number },
): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  try {
    const id = await withTransaction(pool, async q => {
      const { rows } = await q.query<{ id: number }>(
        'insert into users (name, email, password_hash) values ($1, $2, $3) returning id',
        [input.name, input.email, input.passwordHash],
      );
      const userId = rows[0]!.id;
      await q.query('insert into staff_access (user_id, access, created_by) values ($1, $2::jsonb, $3)', [userId, JSON.stringify(input.access), input.createdBy]);
      // Without this the attendance module would treat an ADMIN login as the Director.
      await q.query(`insert into attendance_roles (user_id, role) values ($1, 'ADMIN')`, [userId]);
      return userId;
    });
    return { ok: true, id };
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return { ok: false, error: 'There is already a login with this email.' };
    throw error;
  }
}

export async function setAccess(q: Queryable, userId: number, access: StaffAccess): Promise<boolean> {
  const { rowCount } = await q.query('update staff_access set access = $2::jsonb, updated_at = now() where user_id = $1', [userId, JSON.stringify(access)]);
  return (rowCount ?? 0) > 0;
}

/** A new temporary password, to be changed at the next sign-in. Open sessions are ended. */
export async function resetPassword(pool: PoolLike, userId: number, passwordHash: string): Promise<boolean> {
  return withTransaction(pool, async q => {
    const found = await q.query('update staff_access set must_change_password = true, updated_at = now() where user_id = $1', [userId]);
    if (!found.rowCount) return false;
    await q.query('update users set password_hash = $2, updated_at = now() where id = $1', [userId, passwordHash]);
    await q.query(`delete from sessions where sess ->> 'userId' = $1`, [String(userId)]);
    return true;
  });
}

export async function setActive(q: Queryable, userId: number, active: boolean): Promise<boolean> {
  const { rowCount } = await q.query(
    'update users set is_active = $2, updated_at = now() where id = $1 and exists (select 1 from staff_access s where s.user_id = $1)',
    [userId, active],
  );
  return (rowCount ?? 0) > 0;
}
