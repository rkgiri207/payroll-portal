/**
 * What a STAFF login may do. A login without a staff_access row is a full (Director's) login and is not
 * affected by anything here. A staff login is refused everything that is not listed: a new API route is
 * closed to staff until someone adds it to a module below.
 */
import type { Queryable } from '../attendance/db';

export const STAFF_MODULES = ['attendanceDashboard', 'reports'] as const;
export type StaffModule = (typeof STAFF_MODULES)[number];
export type StaffAccess = Record<StaffModule, 'NONE' | 'VIEW'>;

export interface StaffState { access: StaffAccess; mustChangePassword: boolean }

export function normaliseAccess(value: unknown): StaffAccess {
  const given = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(STAFF_MODULES.map(m => [m, given[m] === 'VIEW' ? 'VIEW' : 'NONE'])) as StaffAccess;
}

type Rule = [method: 'GET' | 'POST', path: RegExp];

/** Signing in and out, and changing the password: always open. */
const ALWAYS: Rule[] = [
  ['GET', /^\/healthz$/],
  ['GET', /^\/auth\/(me|access)$/],
  ['POST', /^\/auth\/(login|logout|change-password)$/],
];

/** What any staff login needs to draw the screen, once the temporary password is changed. */
const EVERY_STAFF: Rule[] = [
  ['GET', /^\/company-settings$/],
  ['GET', /^\/company-settings\/logo$/],
  // Only the logo bucket: the same route can also serve payslips and payroll files.
  ['GET', /^\/storage\/objects\/company-assets\/(?!.*\.\.)[A-Za-z0-9._/-]+$/],
  ['GET', /^\/attendance\/admin\/me$/],
];

const MODULE_RULES: Record<StaffModule, Rule[]> = {
  attendanceDashboard: [
    ['GET', /^\/attendance\/admin\/(dashboard|dashboard\/month|unmarked|exceptions|reviews\/pending)$/],
  ],
  reports: [
    ['GET', /^\/attendance\/admin\/leave\/reports\/(register|monthly|on-leave|attendance-register)(\/download)?$/],
    ['GET', /^\/attendance\/admin\/leave\/(calendar\/years|types)$/],
  ],
};

export function staffMayCall(state: StaffState, method: string, path: string): boolean {
  const verb = method === 'HEAD' ? 'GET' : method;
  const matches = (rules: Rule[]) => rules.some(([m, p]) => m === verb && p.test(path));
  if (matches(ALWAYS)) return true;
  if (state.mustChangePassword) return false;
  return matches(EVERY_STAFF) || STAFF_MODULES.some(m => state.access[m] === 'VIEW' && matches(MODULE_RULES[m]));
}

/** The signed-in user: gone or switched off (null), a full login, or a staff login. */
export async function loadSignedIn(q: Queryable, userId: number): Promise<{ staff: StaffState | null } | null> {
  try {
    const { rows } = await q.query<{ is_active: boolean; staff_id: number | null; access: unknown; must_change_password: boolean | null }>(
      `select u.is_active, s.user_id as staff_id, s.access, s.must_change_password
         from users u left join staff_access s on s.user_id = u.id where u.id = $1`,
      [userId],
    );
    const row = rows[0];
    if (!row || !row.is_active) return null;
    return { staff: row.staff_id === null ? null : { access: normaliseAccess(row.access), mustChangePassword: row.must_change_password !== false } };
  } catch (error) {
    // Before migration 20 there is no table, so there can be no staff login either.
    if ((error as { code?: string }).code !== '42P01') throw error;
    const { rows } = await q.query<{ is_active: boolean }>('select is_active from users where id = $1', [userId]);
    return rows[0]?.is_active ? { staff: null } : null;
  }
}
