import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/page-header';
import { CalendarPlus, Check, Clock, Plus, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAcademicYears } from './leave-api';
import { DecisionDialog, EntryDialog, convertLabel, RecalculateDialog, type DecisionMode } from './leave-request-dialogs';
import { ChangeTypeDialog } from './change-type-dialog';
import { useLeaveRequests, type LeaveRequest, type LeaveStatus } from './leave-requests-api';
import { canCancel, decisionLine, isAutoRejected, requestCost, requestDates, STATUS_SHORT, waitingDays } from './request-helpers';
import { PermissionEntryDialog } from './permission-entry-dialog';
import { PermissionRequestsPanel } from './permission-requests-panel';
import { AccessMessage } from './setup';
import { errorText, useMe } from './use-attendance';

type Tab = LeaveStatus | 'ALL';
const TABS: Tab[] = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'ALL'];
const ALL_YEARS = 'all';

function defaultYearId(years: { id: number; startDate: string; endDate: string }[]): number | null {
  const today = new Date().toISOString().slice(0, 10);
  return (years.find(y => y.startDate <= today && today <= y.endDate) ?? years[0])?.id ?? null;
}

export const availableText = (days: number): string => `Available paid leave: ${days} ${days === 1 ? 'day' : 'days'}`;

const paidDaysText = (days: number): string => `${days} paid ${days === 1 ? 'day' : 'days'}`;

/** Unpaid Leave with paid days available: what approval will do. */
export const willUseText = (days: number, typeName: string): string =>
  `${days} available paid ${days === 1 ? 'day' : 'days'} will be used. It will be saved as ${typeName}.`;

export const usedText = (from: string, days: number): string =>
  `Applied as ${from}. ${days === 1 ? 'The available paid day was' : `${days} available paid days were`} used automatically.`;

/** The lines under the cost: what earlier requests leave for this one, and what this one leaves. */
function ForecastLines({ r }: { r: LeaveRequest }) {
  const f = r.forecast;
  if (!f) return null;
  const now = r.ifApproved?.ok ? r.ifApproved : null;
  const earlier = f.earlierDays > 0 && f.earlierDate !== null;
  const differs = earlier && f.paidDays !== null && now !== null && f.paidDays !== now.paidDays;
  return (
    <>
      {differs && <p className="text-sm text-amber-600 dark:text-amber-400">{`If earlier requests are approved first: ${f.paidDays} paid, ${f.lopDays} without pay`}</p>}
      {f.leftAfter !== null && <p className="text-sm text-muted-foreground">{`After this one: ${paidDaysText(f.leftAfter)} left`}</p>}
    </>
  );
}

type CardAction = DecisionMode | 'recalculate' | 'change-type';

export function RequestCard({ r, isDirector, onAct }: { r: LeaveRequest; isDirector: boolean; onAct(mode: CardAction): void }) {
  const wait = r.status === 'PENDING' ? waitingDays(r.submittedAt) : 0;
  const line = decisionLine(r);
  return (
    <Card>
      <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
       <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="font-medium">{r.employeeName} <span className="text-sm font-normal text-muted-foreground">({r.employeeCode}) · {r.campusName}</span></p>
            <p className="text-sm">{r.leaveTypeName} · {requestDates(r)}</p>
          </div>
          <div className="flex flex-col items-end gap-1.5">
          <div className="flex items-center gap-2">
            {r.overLimit && <Badge variant="warning">Over the limit</Badge>}
            {isAutoRejected(r) && <Badge variant="outline">Declined automatically</Badge>}
            {r.submittedVia === 'MANUAL' && <Badge variant="outline">Entered by an administrator</Badge>}
            <Badge variant={r.status === 'APPROVED' ? 'success' : r.status === 'PENDING' ? 'warning' : r.status === 'REJECTED' ? 'destructive' : 'outline'}>{STATUS_SHORT[r.status]}</Badge>
          </div>
            {r.changeState && <Badge variant="outline" data-testid="available-paid-leave">{availableText(r.changeState.available)}</Badge>}
            {r.forecast && r.forecast.earlierDays > 0 && <Badge variant="warning" data-testid="after-earlier">{`After earlier requests: ${r.forecast.remaining} ${r.forecast.remaining === 1 ? 'day' : 'days'}`}</Badge>}
          </div>
        </div>
        {r.status === 'PENDING' && r.ifApproved?.ok ? (
          <div className="text-sm">
            <p><span className="text-muted-foreground">Cost if approved now:</span> {requestCost({ ...r, ...r.ifApproved })} <span className="text-muted-foreground">· {r.academicYearLabel}</span></p>
            {r.ifApproved.paidDays !== r.paidDays && <p className="text-xs text-muted-foreground">{`When applied: ${requestCost(r)}`}</p>}
          </div>
        ) : (
          <p className="text-sm"><span className="text-muted-foreground">Cost:</span> {requestCost(r)} <span className="text-muted-foreground">· {r.academicYearLabel}</span></p>
        )}
        {r.status === 'PENDING' && r.ifApproved?.ok && r.ifApproved.paidFrom && (
          <p className="rounded-md border border-primary/50 bg-primary/10 p-3 text-sm" data-testid="will-use-paid">{willUseText(r.ifApproved.paidDays, r.ifApproved.paidFrom.name)}</p>
        )}
        <ForecastLines r={r} />
        {r.status === 'PENDING' && r.ifApproved && !r.ifApproved.ok && <p className="text-sm text-destructive">{r.ifApproved.message}</p>}
        {r.recalculation && !r.recalculation.possible && <p className="text-xs text-muted-foreground">{`Cannot be changed to paid leave: ${r.recalculation.why}.`}</p>}
        {r.changeState && !r.changeState.canChange && isDirector && <p className="text-xs text-muted-foreground">{r.changeState.why}</p>}
        <p className="text-sm"><span className="text-muted-foreground">Reason:</span> {r.reason}</p>
        {r.typeChange?.auto && <p className="text-sm text-muted-foreground">{usedText(r.typeChange.from, r.paidDays)}</p>}
        {r.typeChange && !r.typeChange.auto && <p className="text-sm text-muted-foreground">{`Changed from ${r.typeChange.from} to ${r.typeChange.to} by the Director on ${requestDates({ startDate: r.typeChange.at, endDate: r.typeChange.at, dayMode: 'FULL' })}: ${r.typeChange.reason}`}</p>}
        {r.overLimit && <p className="text-sm text-muted-foreground">{`Allowed over the limit by the Director: ${r.overLimit}`}</p>}
        {line && <p className="text-sm text-muted-foreground">{line}</p>}
        {r.status === 'PENDING' && wait > 0 && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground"><Clock className="h-3 w-3" />Waiting {wait} day{wait === 1 ? '' : 's'}</p>
        )}
       </div>
        {(r.status === 'PENDING' || canCancel(r) || r.recalculation?.possible || r.changeState) && (
          <div className="flex flex-wrap items-center gap-2 sm:max-w-[260px] sm:shrink-0 sm:justify-end">
            {r.status === 'PENDING' && (
              <>
                <Button size="sm" disabled={!isDirector} onClick={() => onAct('approve')}><Check className="mr-1.5 h-4 w-4" />Approve</Button>
                <Button size="sm" variant="outline" disabled={!isDirector} onClick={() => onAct('reject')}><X className="mr-1.5 h-4 w-4" />Do not approve</Button>
              </>
            )}
            {isDirector && r.recalculation?.possible && <Button size="sm" variant="outline" data-testid="recalculate-leave" onClick={() => onAct('recalculate')}>{convertLabel(r.recalculation.extraDays)}</Button>}
            {isDirector && r.changeState && <Button size="sm" variant="outline" data-testid="change-type" disabled={!r.changeState.canChange} onClick={() => onAct('change-type')}>Change leave type</Button>}
            {canCancel(r) && <Button size="sm" variant="ghost" onClick={() => onAct('cancel')}>Cancel leave</Button>}
            {r.status === 'PENDING' && !isDirector && <span className="text-xs text-muted-foreground">Only the Director can approve or reject.</span>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function LeaveRequestsPage() {
  const me = useMe();
  const years = useAcademicYears();
  const [tab, setTab] = useState<Tab>('PENDING');
  const [yearId, setYearId] = useState<number | null | 'init'>('init');
  const [acting, setActing] = useState<{ request: LeaveRequest; mode: CardAction } | null>(null);
  const [entering, setEntering] = useState(false);
  const [enteringPermission, setEnteringPermission] = useState(false);
  const [kind, setKind] = useState<'LEAVE' | 'PERMISSION'>('LEAVE');

  useEffect(() => {
    if (yearId === 'init' && years.data) setYearId(years.data.length > 0 ? defaultYearId(years.data) : null);
  }, [years.data, yearId]);

  const list = useLeaveRequests(tab, yearId === 'init' ? null : yearId);

  if (me.isLoading || years.isLoading) return <div className="space-y-6"><Skeleton className="h-10 w-64" /><Skeleton className="h-48 w-full" /></div>;
  if (me.isError) return <AccessMessage error={me.error} />;
  if (years.isError) return <AccessMessage error={years.error} />;

  const isDirector = me.data?.role === 'DIRECTOR';
  const counts = list.data?.counts;
  const label = (t: Tab) => (t === 'ALL' ? 'All' : STATUS_SHORT[t]) + (counts && t !== 'ALL' ? ` (${counts[t]})` : '');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="Leave and permission requests" subtitle="Only the Director approves or rejects. Requests also reach the Director on WhatsApp." trail={[{ label: 'Leave' }, { label: 'Leave and permission requests' }]} />
        {kind === 'LEAVE'
          ? <Button variant="outline" onClick={() => setEntering(true)}><Plus className="mr-2 h-4 w-4" />Enter leave for an employee</Button>
          : <Button variant="outline" onClick={() => setEnteringPermission(true)}><Plus className="mr-2 h-4 w-4" />Enter permission for an employee</Button>}
      </div>

      <Tabs value={kind} onValueChange={v => setKind(v as 'LEAVE' | 'PERMISSION')}>
        <TabsList><TabsTrigger value="LEAVE">Leave</TabsTrigger><TabsTrigger value="PERMISSION">Permission</TabsTrigger></TabsList>
      </Tabs>

      {kind === 'PERMISSION' ? <PermissionRequestsPanel isDirector={isDirector} /> : (<>

      <div className="flex flex-wrap items-center gap-3">
      <Tabs value={tab} onValueChange={v => setTab(v as Tab)}>
        <TabsList className="flex-wrap h-auto">{TABS.map(t => <TabsTrigger key={t} value={t}>{label(t)}</TabsTrigger>)}</TabsList>
      </Tabs>
  <div className="ml-auto flex items-center gap-2">
          <span className="text-sm font-medium">Academic year</span>
          <Select value={yearId === 'init' || yearId === null ? ALL_YEARS : String(yearId)} onValueChange={v => setYearId(v === ALL_YEARS ? null : Number(v))}>
            <SelectTrigger className="w-48" aria-label="Academic year"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_YEARS}>All years</SelectItem>
              {(years.data ?? []).map(y => <SelectItem key={y.id} value={String(y.id)}>{y.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <Alert variant="destructive"><AlertDescription>{errorText(list.error)}</AlertDescription></Alert>}
      {list.data && (list.data.requests.length === 0 ? (
        <Alert>
          <CalendarPlus className="h-4 w-4" />
          <AlertDescription>{tab === 'PENDING' ? 'No leave requests are waiting for a decision.' : 'Nothing to show here.'}</AlertDescription>
        </Alert>
      ) : (
        <div className="space-y-3">
          {list.data.requests.map(r => <RequestCard key={r.id} r={r} isDirector={isDirector} onAct={mode => setActing({ request: r, mode })} />)}
        </div>
      ))}

      {acting?.mode === 'recalculate' && <RecalculateDialog key={acting.request.id} request={acting.request} onClose={() => setActing(null)} />}
      {acting?.mode === 'change-type' && <ChangeTypeDialog key={acting.request.id} request={acting.request} onClose={() => setActing(null)} />}
      {acting && acting.mode !== 'recalculate' && acting.mode !== 'change-type' && <DecisionDialog key={`${acting.request.id}:${acting.mode}`} request={acting.request} mode={acting.mode} onClose={() => setActing(null)} />}
      {entering && <EntryDialog isDirector={isDirector} onClose={() => setEntering(false)} />}
      </>)}
      {enteringPermission && <PermissionEntryDialog onClose={() => setEnteringPermission(false)} />}
    </div>
  );
}
