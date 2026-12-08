import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';

/**
 * What the signed-in login may see. This only tidies the screens: the server refuses a staff login
 * everything it was not given, whatever the screens show.
 */
export type StaffAccess = { attendanceDashboard: 'NONE' | 'VIEW'; reports: 'NONE' | 'VIEW' };
export interface AccessInfo { staff: boolean; access: StaffAccess | null; mustChangePassword: boolean; canManageUsers: boolean }

export const STAFF_MODULES: { key: keyof StaffAccess; label: string; help: string; href: string }[] = [
  { key: 'attendanceDashboard', label: 'Attendance dashboard', help: "Who is in, late or not marked. No approving, correcting or selfies.", href: '/attendance' },
  { key: 'reports', label: 'Attendance and leave reports', help: 'View and download the Excel files.', href: '/leave/reports' },
];

export const NO_ACCESS: StaffAccess = { attendanceDashboard: 'NONE', reports: 'NONE' };

/** The pages a staff login can open, in menu order. */
export const staffPages = (access: StaffAccess | null) => STAFF_MODULES.filter(m => access?.[m.key] === 'VIEW');

export class AccessError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function accessRequest<T>(path: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, credentials: 'include',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (!response.ok) throw new AccessError(typeof data?.error === 'string' ? data.error : 'Something went wrong. Please try again.', response.status);
  return data as T;
}

export const accessKey = ['auth', 'access'] as const;
export const useAccess = (enabled = true) =>
  useQuery({ queryKey: accessKey, enabled, retry: false, staleTime: 30_000, queryFn: () => accessRequest<AccessInfo>('/auth/access') });

/** True inside a staff login's screens, so buttons that change things are left out. */
export const ViewOnlyContext = createContext(false);
export const useViewOnly = () => useContext(ViewOnlyContext);
