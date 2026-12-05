import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Pencil } from 'lucide-react';
import { Link, useParams } from 'wouter';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { calcGet, type HistoryRow, type SalaryRow, type BankRow } from '../payroll-calc/api';
import { formatINR } from '@/lib/format';
import { adminGet, type EmployeeProfile } from './api';
import { EmployeeHistory, EmployeeLeave } from './employee-history';
import { formatDay } from './dashboard-helpers';
import { AccessMessage } from './setup';
import { errorText, keys, useMe } from './use-attendance';

/** Salary tab: the current gross and every change, read only. Changes are made in the Payroll Calculator. */
function SalaryPane({ employeeId }: { employeeId: number }) {
  const rows = useQuery({ queryKey: ['profile', 'salary'], queryFn: () => calcGet<{ rows: SalaryRow[] }>('/salary'), retry: false });
  const hist = useQuery({ queryKey: ['profile', 'salary-history', employeeId], queryFn: () => calcGet<{ history: HistoryRow[] }>(`/salary/${employeeId}/history`), retry: false });
  const row = rows.data?.rows.find(r => r.employeeId === employeeId);
  if (rows.isLoading) return <Skeleton className="h-32 w-full" />;
  if (rows.isError) return <Alert variant="destructive"><AlertDescription>{errorText(rows.error)}</AlertDescription></Alert>;
  return (
    <div className="space-y-4" data-testid="profile-salary">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Salary</CardTitle></CardHeader>
        <CardContent className="space-y-1 text-sm">
          <p>Monthly gross: {row?.monthlyGross == null ? <span className="text-muted-foreground">Not set</span> : <span className="font-medium">{formatINR(row.monthlyGross)}</span>}</p>
          <p>PF applies: {row?.pfApplicable == null ? '—' : row.pfApplicable ? 'Yes' : 'No'} · ESI applies: {row?.esiApplicable == null ? '—' : row.esiApplicable ? 'Yes' : 'No'}</p>
          {row?.lastWorkingDay && <p>Last working day: {formatDay(row.lastWorkingDay)}</p>}
          <p className="pt-1 text-xs text-muted-foreground">To change it, use the Payroll Calculator (Salary tab).</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Salary changes</CardTitle></CardHeader>
        <CardContent className="space-y-1 text-sm">
          {(hist.data?.history ?? []).length === 0 ? <p className="text-muted-foreground">No changes recorded.</p> : hist.data!.history.map(h => (
            <p key={h.id} className="flex flex-wrap justify-between gap-2 border-b py-1 last:border-0">
              <span>From {h.effectiveMonth.slice(0, 7)}{h.note ? ` · ${h.note}` : ''}</span><span className="tabular-nums">{formatINR(h.monthlyGross)}</span>
            </p>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

/** Bank tab: only the last four digits and the IFSC code, as everywhere else. */
function BankPane({ employeeId }: { employeeId: number }) {
  const bank = useQuery({ queryKey: ['profile', 'bank'], queryFn: () => calcGet<{ rows: BankRow[] }>('/bank'), retry: false });
  const row = bank.data?.rows.find(r => r.employeeId === employeeId);
  if (bank.isLoading) return <Skeleton className="h-24 w-full" />;
  if (bank.isError) return <Alert variant="destructive"><AlertDescription>{errorText(bank.error)}</AlertDescription></Alert>;
  return (
    <Card data-testid="profile-bank">
      <CardHeader className="pb-2"><CardTitle className="text-base">Bank</CardTitle></CardHeader>
      <CardContent className="space-y-1 text-sm">
        {row?.accountLast4 ? (<><p>Account ending {row.accountLast4}</p><p>IFSC: {row.ifsc ?? '—'}</p></>) : <p className="text-muted-foreground">No bank details yet.</p>}
        <p className="pt-1 text-xs text-muted-foreground">Add or change them in the Payroll Calculator (Bank tab).</p>
      </CardContent>
    </Card>
  );
}

/** The employee's profile: who they are, and a month of attendance, leave, balance and permission history. */
export function ProfileView({ profile, isDirector = false, canSeePay = false }: { profile: EmployeeProfile; isDirector?: boolean; canSeePay?: boolean }) {
  const e = profile.employee;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
       <div>
        <h1 className="text-3xl font-bold tracking-tight">{e.employeeName}</h1>
        <p className="mt-1 text-muted-foreground">
          {e.employeeCode}{e.designation ? ` · ${e.designation}` : ''}{e.branch ? ` · ${e.branch}` : ''}
          {e.status !== 'ACTIVE' && <Badge variant="secondary" className="ml-2">Inactive</Badge>}
        </p>
       </div>
       {canSeePay && <Button variant="outline" asChild><Link href="/employees"><Pencil className="mr-2 h-4 w-4" />Edit details</Link></Button>}
      </div>

      <Tabs defaultValue="attendance">
        <TabsList>
          <TabsTrigger value="attendance">Attendance</TabsTrigger>
          <TabsTrigger value="leave">Leave</TabsTrigger>
          {canSeePay && <TabsTrigger value="salary">Salary</TabsTrigger>}
          {isDirector && <TabsTrigger value="bank">Bank</TabsTrigger>}
        </TabsList>
        <TabsContent value="attendance" className="mt-4 space-y-6">

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Attendance registration</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p>WhatsApp number: {profile.registration?.whatsapp ?? <span className="text-muted-foreground">Not registered</span>}</p>
            <p>Marks attendance: {profile.registration?.attendanceApplicable === false ? 'No' : 'Yes'}</p>
            <p>Works during school vacations: {profile.registration?.reportsDuringVacations ? 'Yes' : 'No'}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Campus</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {profile.assignments.length === 0 ? <p className="text-muted-foreground">No campus assigned.</p> : profile.assignments.map(a => (
              <p key={a.id}>
                <span className="font-medium">{a.campusName}</span>{' '}
                <Badge variant={a.kind === 'PRIMARY' ? 'default' : 'outline'}>{a.kind === 'PRIMARY' ? 'Main' : 'Temporary'}</Badge>
                <span className="block text-xs text-muted-foreground">From {formatDay(a.startDate)}{a.endDate ? ` to ${formatDay(a.endDate)}` : ''}</span>
              </p>
            ))}
          </CardContent>
        </Card>
      </div>

      <EmployeeHistory employeeId={e.id} employeeName={e.employeeName} isDirector={isDirector} showLeave={false} />
        </TabsContent>
        <TabsContent value="leave" className="mt-4"><EmployeeLeave employeeId={e.id} /></TabsContent>
        {canSeePay && <TabsContent value="salary" className="mt-4"><SalaryPane employeeId={e.id} /></TabsContent>}
        {isDirector && <TabsContent value="bank" className="mt-4"><BankPane employeeId={e.id} /></TabsContent>}
      </Tabs>
    </div>
  );
}

export default function EmployeeProfilePage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const me = useMe();
  const profile = useQuery({
    queryKey: keys.profile(id),
    queryFn: () => adminGet<EmployeeProfile>(`/employees/${id}/profile`),
    enabled: Number.isInteger(id) && id > 0, retry: false,
  });

  return (
    <div className="space-y-6" data-testid="page-attendance-profile">
      <Link href="/attendance" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" />Back to attendance
      </Link>
      {profile.isLoading ? <Skeleton className="h-64 w-full" /> : profile.isError ? (
        profile.error && (profile.error as { status?: number }).status === 404
          ? <Alert variant="destructive"><AlertDescription>Employee not found.</AlertDescription></Alert>
          : <AccessMessage error={profile.error} />
      ) : profile.data ? <ProfileView profile={profile.data} isDirector={me.data?.role === 'DIRECTOR'} canSeePay={me.data?.role === 'DIRECTOR' || me.data?.role === 'ADMIN'} /> : <Alert variant="destructive"><AlertDescription>{errorText(null)}</AlertDescription></Alert>}
    </div>
  );
}
