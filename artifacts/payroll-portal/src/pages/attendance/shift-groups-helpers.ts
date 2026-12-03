import type { AssignPreview, EmployeeRow, ShiftGroup } from './api';
import { nextDay } from './shift-edit-helpers';

/** "3 people, 1 shift" under a group's name, or "no shift yet" when it cannot be used. */
export function groupLine(g: Pick<ShiftGroup, 'employees' | 'shiftCount'>): string {
  const people = `${g.employees} ${g.employees === 1 ? 'person' : 'people'}`;
  return g.shiftCount === 0 ? `${people}, no shift yet` : `${people}, ${g.shiftCount} ${g.shiftCount === 1 ? 'shift' : 'shifts'}`;
}

/** The campus the chosen people share, or why they cannot be assigned together. */
export function assignCampus(employees: Pick<EmployeeRow, 'employeeName' | 'primaryCampusId' | 'primaryCampusName'>[]): { campusId: number | null; problem: string | null } {
  const without = employees.filter(e => e.primaryCampusId === null || e.primaryCampusId === undefined);
  if (without.length > 0) return { campusId: null, problem: `${without.slice(0, 4).map(e => e.employeeName).join(', ')}${without.length > 4 ? ' and more' : ''} ${without.length === 1 ? 'has' : 'have'} no main campus yet. Set a campus first (Set up).` };
  const campuses = new Set(employees.map(e => e.primaryCampusId));
  if (campuses.size > 1) return { campusId: null, problem: 'These people work at different campuses. A shift group belongs to one campus, so assign one campus at a time.' };
  return { campusId: employees[0]?.primaryCampusId ?? null, problem: employees.length === 0 ? 'Choose at least one person.' : null };
}

export interface AssignForm { groupId: string; temporary: boolean; startDate: string; endDate: string }

/** Starts tomorrow by default, and a week long when it is a temporary swap. */
export function defaultAssignDates(today: string): { startDate: string; endDate: string } {
  const start = nextDay(today);
  let end = start;
  for (let i = 0; i < 6; i += 1) end = nextDay(end);
  return { startDate: start, endDate: end };
}

export const assignBody = (f: AssignForm, employeeIds: number[]) => ({
  groupId: Number(f.groupId), employeeIds, startDate: f.startDate, endDate: f.temporary ? f.endDate : null,
});

export function assignSaveState(preview: AssignPreview | null, acknowledged: boolean): { canSave: boolean; reason: string | null } {
  if (!preview) return { canSave: false, reason: 'Review the change first.' };
  if (preview.blockers.length > 0) return { canSave: false, reason: 'Fix the problems above first.' };
  if (preview.warnings.length > 0 && !acknowledged) return { canSave: false, reason: 'Tick the box to confirm you have read the warnings.' };
  return { canSave: true, reason: null };
}
