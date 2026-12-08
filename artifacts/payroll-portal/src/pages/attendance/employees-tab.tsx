import { Link } from 'wouter';
import { formatDay } from './holiday-helpers';
import { serviceEndDate } from '@/lib/service-end';
import { RejoinDialog, type RejoinInfo } from './rejoin-dialog';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Download, Plus, Search, Settings2, UserRound, UserRoundPlus } from 'lucide-react';
import { downloadCsv, toCsv } from '@/lib/csv';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { todayIst, adminGet, formatWhatsapp, type EmployeeRow } from './api';
import { AddEmployeeDialog, EmployeeSetupDialog } from './employee-dialogs';
import { AssignShiftDialog } from './shift-groups-ui';
import { errorText, keys, useCampuses, useMe, useRefresh } from './use-attendance';

const PAGE_SIZE = 50;

export type EmployeeChip = 'ALL' | 'ATTENTION' | 'BANK' | 'WHATSAPP' | 'LEAVING';

/** Why a person needs attention: no WhatsApp number, no campus, no joining date, no salary set-up or no bank details. */
export const needsAttention = (e: EmployeeRow): boolean =>
  e.status === 'ACTIVE' && (!e.whatsapp || !e.primaryCampusName || !e.joiningDate || e.salarySet === false || e.bankSet === false);

export function chipMatches(chip: EmployeeChip, e: EmployeeRow): boolean {
  switch (chip) {
    case 'ATTENTION': return needsAttention(e);
    case 'BANK': return e.status === 'ACTIVE' && e.bankSet === false;
    case 'WHATSAPP': return e.status === 'ACTIVE' && !e.whatsapp;
    case 'LEAVING': return e.status === 'ACTIVE' && Boolean(e.lastWorkingDay);
    default: return true;
  }
}

export function EmployeesTab({ standalone = false }: { standalone?: boolean } = {}) {
  const campuses = useCampuses();
  const startSearch = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('search') ?? '' : '';
  const [search, setSearch] = useState(startSearch);
  const [debounced, setDebounced] = useState(startSearch);
  const [status, setStatus] = useState<'ACTIVE' | 'ALL'>('ACTIVE');
  const [page, setPage] = useState(1);
  const [chip, setChip] = useState<EmployeeChip>('ALL');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<EmployeeRow | null>(null);
  // People ticked for a shift change. Kept by id so the choice survives paging and searching.
  const [picked, setPicked] = useState<Map<number, EmployeeRow>>(new Map());
  const [assigning, setAssigning] = useState(false);
  const isDirector = useMe().data?.role === 'DIRECTOR';
  const refresh = useRefresh();
  // Staff whose service ended on 30 April. Only the Director chooses who rejoins.
  const [rejoining, setRejoining] = useState(false);
  const rejoin = useQuery({ queryKey: ['attendance', 'rejoin'], queryFn: () => adminGet<RejoinInfo>('/rejoin'), enabled: isDirector, retry: false });
  const waiting = rejoin.data?.candidates.length ?? 0;
  const toggle = (e: EmployeeRow, on: boolean) => setPicked(prev => { const next = new Map(prev); if (on) next.set(e.id, e); else next.delete(e.id); return next; });

  useEffect(() => {
    const timer = setTimeout(() => { setDebounced(search); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
  if (debounced) params.set('search', debounced);
  if (status === 'ACTIVE') params.set('status', 'ACTIVE');
  const query = params.toString();

  const list = useQuery({
    queryKey: keys.employees(query),
    queryFn: () => adminGet<{ employees: EmployeeRow[]; total: number }>(`/employees?${query}`),
    retry: false, placeholderData: previous => previous,
  });
  const shown = (list.data?.employees ?? []).filter(e => chipMatches(chip, e));
  const chipCount = (c: EmployeeChip) => (list.data?.employees ?? []).filter(e => chipMatches(c, e)).length;
  const payrollKnown = (list.data?.employees ?? []).some(e => e.salarySet !== undefined);
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        {standalone ? <div /> : (
          <div>
            <CardTitle className="text-lg">Employees</CardTitle>
            <CardDescription>Register each employee&apos;s WhatsApp number and campus. New employees can be added here too.</CardDescription>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {isDirector && picked.size > 0 && (
            <>
              <Button variant="ghost" onClick={() => setPicked(new Map())}>Clear ({picked.size})</Button>
              <Button variant="secondary" onClick={() => setAssigning(true)} data-testid="assign-shift"><CalendarClock className="mr-2 h-4 w-4" />Assign to shift ({picked.size})</Button>
            </>
          )}
          {isDirector && waiting > 0 && (
            <Button variant="secondary" onClick={() => setRejoining(true)} data-testid="rejoin-staff"><UserRoundPlus className="mr-2 h-4 w-4" />Rejoin staff ({waiting})</Button>
          )}
          <Button variant="outline" disabled={shown.length === 0} data-testid="download-employees" onClick={() => downloadCsv('employees.csv', toCsv(
            ['Code', 'Name', 'Designation', 'Status', 'Campus', 'Shift', 'WhatsApp registered', 'Salary set', 'Bank details added', 'Last working day'],
            shown.map(e => [e.employeeCode, e.employeeName, e.designation, e.status, e.primaryCampusName, e.shiftName, e.whatsapp ? 'Yes' : 'No', e.salarySet === undefined ? '' : e.salarySet ? 'Yes' : 'No', e.bankSet === undefined ? '' : e.bankSet ? 'Yes' : 'No', e.lastWorkingDay ?? '']),
          ))}><Download className="mr-2 h-4 w-4" />Download</Button>
          <Button onClick={() => setAdding(true)}><Plus className="mr-2 h-4 w-4" />Add employee</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-9" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name or code" aria-label="Search employees" />
          </div>
          <Select value={status} onValueChange={v => { setStatus(v as 'ACTIVE' | 'ALL'); setPage(1); }}>
            <SelectTrigger className="sm:w-44" aria-label="Show"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ACTIVE">Active employees</SelectItem>
              <SelectItem value="ALL">All employees</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick filters" data-testid="employee-chips">
          {([['ALL', 'All'], ['ATTENTION', 'Needs attention'], ...(payrollKnown ? [['BANK', 'No bank details']] : []), ['WHATSAPP', 'No WhatsApp number'], ['LEAVING', 'Leaving soon']] as [EmployeeChip, string][]).map(([key, label]) => (
            <button key={key} type="button" aria-pressed={chip === key} onClick={() => setChip(key)}
              className={`rounded-full border px-3 py-1 text-xs transition-colors ${chip === key ? 'border-primary bg-primary/15 text-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
              {label}{key !== 'ALL' ? ` (${chipCount(key)})` : ''}
            </button>
          ))}
        </div>

        {list.isLoading ? <Skeleton className="h-48 w-full" /> : list.isError ? (
          <Alert variant="destructive"><AlertDescription>{errorText(list.error)}</AlertDescription></Alert>
        ) : shown.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {debounced || chip !== 'ALL' ? 'No employees match these choices.' : 'No employees yet. Add one, or upload payroll to bring employees in.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  {isDirector && <TableHead className="w-10"><span className="sr-only">Choose</span></TableHead>}
                  <TableHead>Employee</TableHead><TableHead>Joining date</TableHead><TableHead>Service ends</TableHead><TableHead>Campus</TableHead><TableHead>Shift</TableHead><TableHead>WhatsApp number</TableHead>
                  <TableHead>Attendance</TableHead>{payrollKnown && <TableHead>Salary</TableHead>}{payrollKnown && <TableHead>Bank</TableHead>}<TableHead className="w-60" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map(e => (
                  <TableRow key={e.id}>
                    {isDirector && (
                      <TableCell>
                        <Checkbox checked={picked.has(e.id)} onCheckedChange={v => toggle(e, v === true)} aria-label={`Choose ${e.employeeName} for a shift change`} disabled={e.status !== 'ACTIVE'} />
                      </TableCell>
                    )}
                    <TableCell>
                      <div className="font-medium"><Link href={`/attendance/employees/${e.id}`} className="hover:text-primary hover:underline">{e.employeeName}</Link>{e.status !== 'ACTIVE' && <Badge variant="secondary" className="ml-2">Inactive</Badge>}</div>
                      <div className="text-xs text-muted-foreground">{e.employeeCode}{e.designation ? ` · ${e.designation}` : ''}</div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap" data-testid="joining-cell">
                      {e.joiningDate ? formatDay(e.joiningDate.slice(0, 10)) : <Badge variant="destructive" title="No joining date: no leave is credited">No joining date</Badge>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap" data-testid="service-cell">
                      {e.status === 'ACTIVE' ? formatDay((e.lastWorkingDay ?? serviceEndDate(todayIst(), e.joiningDate)).slice(0, 10))
                        : e.lastWorkingDay ? <>{formatDay(e.lastWorkingDay.slice(0, 10))}{e.lastWorkingDay.slice(5, 10) === '04-30' && <Badge variant="destructive" className="ml-2">Service ended</Badge>}</>
                          : <span className="text-muted-foreground">-</span>}
                    </TableCell>
                    <TableCell>
                      {e.primaryCampusName ?? <Badge variant="destructive">Not set</Badge>}
                      {e.activeTemporary > 0 && <span className="ml-2 text-xs text-muted-foreground">+{e.activeTemporary} temporary</span>}
                    </TableCell>
                    <TableCell data-testid="shift-cell">
                      {e.shiftName ? <>{e.shiftName}{e.shiftTemporary && <Badge variant="outline" className="ml-2">Temporary</Badge>}</> : <span className="text-muted-foreground">-</span>}
                    </TableCell>
                    <TableCell>{e.whatsapp ? <span className="tabular-nums">{formatWhatsapp(e.whatsapp)}</span> : <Badge variant="warning">Not registered</Badge>}</TableCell>
                    <TableCell>{e.attendanceApplicable ? <Badge variant="success">On</Badge> : <Badge variant="secondary">Off</Badge>}{e.reportsDuringVacations && <Badge variant="outline" className="ml-1" title="Works during school vacations">Vacations</Badge>}</TableCell>
                    {payrollKnown && <TableCell>{e.lastWorkingDay && e.status === 'ACTIVE' ? <Badge variant="warning" title="Paid up to this day, then switched off">Leaves {e.lastWorkingDay}</Badge> : e.salarySet ? <Badge variant="success">Set</Badge> : <Badge variant="destructive">Missing</Badge>}</TableCell>}
                    {payrollKnown && <TableCell>{e.bankSet ? <Badge variant="success">Added</Badge> : <Badge variant="destructive">Missing</Badge>}</TableCell>}
                    <TableCell>
                      <div className="flex justify-end gap-2 whitespace-nowrap">
                        <Button variant="outline" size="sm" asChild><Link href={`/attendance/employees/${e.id}`} aria-label={`View profile of ${e.employeeName}`}><UserRound className="mr-2 h-4 w-4" />View profile</Link></Button>
                        <Button variant="outline" size="sm" onClick={() => setEditing(e)}><Settings2 className="mr-2 h-4 w-4" />Set up</Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        {pages > 1 && (
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>{total} employees · page {page} of {pages}</span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</Button>
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next</Button>
            </div>
          </div>
        )}
      </CardContent>

      {assigning && picked.size > 0 && (
        <AssignShiftDialog employees={[...picked.values()]} onClose={() => setAssigning(false)}
          onDone={() => { setAssigning(false); setPicked(new Map()); refresh(['attendance', 'employees'], keys.campuses); }} />
      )}
      {rejoining && rejoin.data && (
        <RejoinDialog info={rejoin.data} onClose={() => setRejoining(false)}
          onDone={() => { setRejoining(false); refresh(['attendance', 'rejoin'], ['attendance', 'employees'], keys.campuses); }} />
      )}
      {adding && <AddEmployeeDialog campuses={campuses.data ?? []} onClose={() => setAdding(false)} />}
      {editing && <EmployeeSetupDialog key={editing.id} employee={editing} campuses={campuses.data ?? []} onClose={() => setEditing(null)} />}
    </Card>
  );
}
