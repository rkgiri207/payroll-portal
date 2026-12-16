import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Camera, Check, X } from 'lucide-react';
import { Link } from 'wouter';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { adminGet, adminPatch, adminPost, todayIst, type AlertProblem, type ExceptionRow, type FeedEvent, type OnLeaveItem, type PermissionToday, type UnmarkedEmployee } from './api';
import { dayMonth, permissionActive, permissionRange } from './dashboard-stats';
import {
  alertKindLabel, describeAlert, describeEvent, describeGps, describeReview, exceptionLabel, formatDay, formatTime,
  timeAgo, type Label as ToneLabel,
} from './dashboard-helpers';
import { ManualEntryDialog } from './manual-entry-dialog';
import { SelfieDialog } from './selfie-dialog';
import { useViewOnly } from '@/lib/access';
import { errorText, keys, useRefresh } from './use-attendance';

export function ToneBadge({ label }: { label: ToneLabel }) {
  if (label.tone === 'bad') return <Badge variant="destructive">{label.text}</Badge>;
  if (label.tone === 'good') return <Badge variant="success">{label.text}</Badge>;
  if (label.tone === 'warn') return <Badge variant="warning">{label.text}</Badge>;
  return <Badge variant="secondary">{label.text}</Badge>;
}

export const EmployeeLink = ({ id, name, code }: { id: number; name: string; code: string }) => {
  const viewOnly = useViewOnly();
  return (
    <div>
      {viewOnly ? <span className="font-medium">{name}</span>
        : <Link href={`/attendance/employees/${id}`} className="font-medium text-primary underline-offset-4 hover:underline">{name}</Link>}
      <div className="text-xs text-muted-foreground">{code}</div>
    </div>
  );
};

const Empty = ({ children }: { children: string }) => <p className="py-10 text-center text-sm text-muted-foreground">{children}</p>;

// ── Live feed ─────────────────────────────────────────────────────────────────
export function FeedList(props: { events: FeedEvent[]; fresh?: Set<string>; showSelfie?: boolean; empty?: string }) {
  const { events, fresh, empty = 'No attendance recorded yet today.' } = props;
  const viewOnly = useViewOnly();
  const showSelfie = (props.showSelfie ?? true) && !viewOnly;
  const [viewing, setViewing] = useState<FeedEvent | null>(null);
  if (events.length === 0) return <Empty>{empty}</Empty>;
  return (
    <>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Time</TableHead><TableHead>Employee</TableHead><TableHead>Campus</TableHead><TableHead>What</TableHead>
              <TableHead>Location</TableHead><TableHead>Director alert</TableHead><TableHead>Review</TableHead>
              {showSelfie && <TableHead className="w-12"><span className="sr-only">Selfie</span></TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map(e => (
              <TableRow key={e.id} className={cn(fresh?.has(e.id) && 'bg-primary/10 transition-colors')} data-testid="feed-row">
                <TableCell className="whitespace-nowrap">
                  <div className="font-medium tabular-nums">{formatTime(e.serverTs)}</div>
                  <div className="text-xs text-muted-foreground">{timeAgo(e.serverTs)}</div>
                </TableCell>
                <TableCell><EmployeeLink id={e.employeeId} name={e.employeeName} code={e.employeeCode} /></TableCell>
                <TableCell>{e.campusName}</TableCell>
                <TableCell>
                  <Badge variant={e.eventType === 'IN' ? 'default' : 'secondary'} className="mr-2">{e.eventType}</Badge>
                  <ToneBadge label={describeEvent(e)} />
                </TableCell>
                <TableCell><ToneBadge label={describeGps(e)} /></TableCell>
                <TableCell><ToneBadge label={describeAlert(e.directorAlert)} /></TableCell>
                <TableCell><ToneBadge label={describeReview(e.reviewStatus)} /></TableCell>
                {showSelfie && (
                  <TableCell>
                    {e.hasSelfie && (
                      <Button variant="ghost" size="icon" aria-label={`View selfie of ${e.employeeName}`} onClick={() => setViewing(e)}>
                        <Camera className="h-4 w-4" />
                      </Button>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {viewing && <SelfieDialog eventId={viewing.id} title={`${viewing.employeeName} · ${viewing.eventType} ${formatTime(viewing.serverTs)}`} onClose={() => setViewing(null)} />}
    </>
  );
}

// ── Unmarked ──────────────────────────────────────────────────────────────────
export function UnmarkedList({ date = null, canCorrect = false }: { date?: string | null; canCorrect?: boolean }) {
  const [adding, setAdding] = useState<UnmarkedEmployee | null>(null);
  const list = useQuery({
    queryKey: date === null ? keys.unmarked : [...keys.unmarked, date],
    queryFn: () => adminGet<{ workDate: string; unmarked: UnmarkedEmployee[] }>(date ? `/unmarked?date=${date}` : '/unmarked'),
    refetchInterval: date === null ? 30_000 : false, refetchIntervalInBackground: false, retry: false,
  });
  if (list.isLoading) return <Skeleton className="h-32 w-full" />;
  if (list.isError) return <Alert variant="destructive"><AlertDescription>{errorText(list.error)}</AlertDescription></Alert>;
  const rows = list.data?.unmarked ?? [];
  if (rows.length === 0) return <Empty>{date === null ? 'Nobody is unmarked. Everyone expected today has checked in.' : 'Nobody was unmarked that day. Everyone expected had checked in.'}</Empty>;
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        {date === null ? 'Expected today but no check-in yet.' : 'Expected that day but with no check-in.'} This is not an absence: nobody is ever marked absent automatically.
      </p>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Campus</TableHead>{canCorrect && <TableHead className="w-36" />}</TableRow></TableHeader>
          <TableBody>
            {rows.map(r => (
              <TableRow key={r.employeeId} data-testid="unmarked-row">
                <TableCell><EmployeeLink id={r.employeeId} name={r.employeeName} code={r.employeeCode} /></TableCell>
                <TableCell>{r.campusName}</TableCell>
                {canCorrect && <TableCell className="text-right"><Button size="sm" variant="outline" data-testid="unmarked-add" onClick={() => setAdding(r)}>Add missed check-in</Button></TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {adding && <ManualEntryDialog key={adding.employeeId} employeeId={adding.employeeId} employeeName={adding.employeeName} date={date ?? todayIst()} type="IN" open onClose={() => setAdding(null)} />}
    </>
  );
}

// ── Exceptions ────────────────────────────────────────────────────────────────
function ExceptionDialog({ exception, onClose }: { exception: ExceptionRow; onClose(): void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: () => adminPatch(`/exceptions/${exception.id}`, { status: 'RESOLVED', note }),
    onSuccess: () => { refresh(keys.exceptions, keys.dashboard); toast({ title: 'Exception dismissed' }); onClose(); },
    onError: e => setError(errorText(e)),
  });
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{exceptionLabel(exception.kind)}</DialogTitle>
          <DialogDescription>{exception.employeeName} · {formatDay(exception.workDate)}{exception.campusName ? ` · ${exception.campusName}` : ''}</DialogDescription>
        </DialogHeader>
        {exception.detail && <p className="text-sm">{exception.detail}</p>}
        <div className="space-y-1.5">
          <Label htmlFor="exception-note">Note (optional)</Label>
          <Textarea id="exception-note" value={note} onChange={e => setNote(e.target.value)} maxLength={300} placeholder="What did you find or do?" />
        </div>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => act.mutate()} disabled={act.isPending}>{act.isPending ? 'Dismissing…' : 'Dismiss alert (no change to pay)'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ExceptionsList({ canCorrect = false }: { canCorrect?: boolean } = {}) {
  const [adding, setAdding] = useState<ExceptionRow | null>(null);
  const [selected, setSelected] = useState<ExceptionRow | null>(null);
  const viewOnly = useViewOnly();
  const list = useQuery({
    queryKey: keys.exceptions,
    queryFn: () => adminGet<{ exceptions: ExceptionRow[] }>('/exceptions?status=OPEN'),
    refetchInterval: 20_000, refetchIntervalInBackground: false, retry: false,
  });
  if (list.isLoading) return <Skeleton className="h-32 w-full" />;
  if (list.isError) return <Alert variant="destructive"><AlertDescription>{errorText(list.error)}</AlertDescription></Alert>;
  const rows = list.data?.exceptions ?? [];
  if (rows.length === 0) return <Empty>No open exceptions.</Empty>;
  return (
    <>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow><TableHead>Employee</TableHead><TableHead>Issue</TableHead><TableHead>Day</TableHead><TableHead>Campus</TableHead><TableHead className="w-64" /></TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(x => (
              <TableRow key={x.id} data-testid="exception-row">
                <TableCell><EmployeeLink id={x.employeeId} name={x.employeeName} code={x.employeeCode} /></TableCell>
                <TableCell>
                  <div>{exceptionLabel(x.kind)}</div>
                  {x.detail && <div className="max-w-xs text-xs text-muted-foreground">{x.detail}</div>}
                </TableCell>
                <TableCell className="whitespace-nowrap">{formatDay(x.workDate)}</TableCell>
                <TableCell>{x.campusName ?? '—'}</TableCell>
                <TableCell className="space-x-1 whitespace-nowrap">
                  {canCorrect && x.kind === 'MISSING_OUT' && <Button size="sm" variant="outline" data-testid="exception-add-out" onClick={() => setAdding(x)}>Add missed check-out</Button>}
                  {!viewOnly && <Button size="sm" variant="outline" onClick={() => setSelected(x)}>Dismiss alert (no change to pay)</Button>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {selected && <ExceptionDialog key={selected.id} exception={selected} onClose={() => setSelected(null)} />}
      {adding && <ManualEntryDialog key={adding.id} employeeId={adding.employeeId} employeeName={adding.employeeName} date={adding.workDate} type="OUT" open onClose={() => setAdding(null)} />}
    </>
  );
}

// ── Pending review ────────────────────────────────────────────────────────────
function RejectDialog({ event, onClose }: { event: FeedEvent; onClose(): void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const reject = useMutation({
    mutationFn: () => adminPatch(`/events/${event.id}/review`, { status: 'REJECTED', note }),
    onSuccess: () => { refresh(keys.pending, keys.dashboard); toast({ title: 'Marked as rejected' }); onClose(); },
    onError: e => setError(errorText(e)),
  });
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reject this entry?</DialogTitle>
          <DialogDescription>
            {event.employeeName} · {event.eventType} at {formatTime(event.serverTs)}. The record is kept and marked rejected.{event.eventType === 'IN' ? ' The day then counts as not checked in, which can mean loss of pay.' : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="reject-note">Reason (required)</Label>
          <Textarea id="reject-note" value={note} onChange={e => setNote(e.target.value)} maxLength={300} />
        </div>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" onClick={() => reject.mutate()} disabled={reject.isPending || !note.trim()}>Reject entry</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PendingList() {
  const viewOnly = useViewOnly();
  const { toast } = useToast();
  const refresh = useRefresh();
  const [rejecting, setRejecting] = useState<FeedEvent | null>(null);
  const [viewing, setViewing] = useState<FeedEvent | null>(null);
  const list = useQuery({
    queryKey: keys.pending,
    queryFn: () => adminGet<{ events: FeedEvent[] }>('/reviews/pending'),
    refetchInterval: 20_000, refetchIntervalInBackground: false, retry: false,
  });
  const approve = useMutation({
    mutationFn: (id: string) => adminPatch(`/events/${id}/review`, { status: 'APPROVED' }),
    onSuccess: () => { refresh(keys.pending, keys.dashboard); toast({ title: 'Approved' }); },
    onError: e => toast({ title: 'Could not approve', description: errorText(e), variant: 'destructive' }),
  });

  if (list.isLoading) return <Skeleton className="h-32 w-full" />;
  if (list.isError) return <Alert variant="destructive"><AlertDescription>{errorText(list.error)}</AlertDescription></Alert>;
  const rows = list.data?.events ?? [];
  if (rows.length === 0) return <Empty>Nothing is waiting for review.</Empty>;
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">Recent check-ins and check-outs (last 14 days) not yet reviewed. Selfies are for review only.</p>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow><TableHead>When</TableHead><TableHead>Employee</TableHead><TableHead>Campus</TableHead><TableHead>What</TableHead><TableHead>Location</TableHead><TableHead className="w-56" /></TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(e => (
              <TableRow key={e.id} data-testid="pending-row">
                <TableCell className="whitespace-nowrap">
                  <div className="tabular-nums">{formatTime(e.serverTs)}</div>
                  <div className="text-xs text-muted-foreground">{timeAgo(e.serverTs)}</div>
                </TableCell>
                <TableCell><EmployeeLink id={e.employeeId} name={e.employeeName} code={e.employeeCode} /></TableCell>
                <TableCell>{e.campusName}</TableCell>
                <TableCell><Badge variant={e.eventType === 'IN' ? 'default' : 'secondary'} className="mr-2">{e.eventType}</Badge><ToneBadge label={describeEvent(e)} /></TableCell>
                <TableCell><ToneBadge label={describeGps(e)} /></TableCell>
                <TableCell>
                  {viewOnly ? null : <div className="flex flex-wrap items-center gap-1">
                    {e.hasSelfie && <Button variant="ghost" size="icon" aria-label={`View selfie of ${e.employeeName}`} onClick={() => setViewing(e)}><Camera className="h-4 w-4" /></Button>}
                    <Button size="sm" variant="outline" onClick={() => approve.mutate(e.id)} disabled={approve.isPending}><Check className="mr-1 h-4 w-4" />{e.punctuality === 'LATE' ? 'Accept entry (late mark stays)' : 'Accept entry'}</Button>
                    <Button size="sm" variant="outline" onClick={() => setRejecting(e)}><X className="mr-1 h-4 w-4" />{e.eventType === 'IN' ? 'Reject entry (counts as not checked in)' : 'Reject entry'}</Button>
                  </div>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {rejecting && <RejectDialog key={rejecting.id} event={rejecting} onClose={() => setRejecting(null)} />}
      {viewing && <SelfieDialog eventId={viewing.id} title={`${viewing.employeeName} · ${viewing.eventType} ${formatTime(viewing.serverTs)}`} onClose={() => setViewing(null)} />}
    </>
  );
}

// ── Alert problems ────────────────────────────────────────────────────────────
/** Send again or dismiss one failed alert. Only the Director sees these buttons. */
function AlertButtons({ alert }: { alert: AlertProblem }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const act = useMutation({
    mutationFn: (what: 'retry' | 'dismiss') => adminPost(`/alerts/${alert.id}/${what}`, {}),
    onSuccess: (_r, what) => { refresh(keys.dashboard); toast({ title: what === 'retry' ? 'Queued to send again' : 'Alert dismissed' }); },
    onError: e => toast({ title: 'Could not do that', description: errorText(e), variant: 'destructive' }),
  });
  return (
    <div className="flex gap-2">
      {alert.status === 'FAILED' && <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate('retry')}>Send again</Button>}
      <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate('dismiss')}>Dismiss</Button>
    </div>
  );
}

export function AlertProblems({ items, canAct = false }: { items: AlertProblem[]; canAct?: boolean }) {
  if (items.length === 0) return <Empty>No WhatsApp alert problems.</Empty>;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow><TableHead>When</TableHead><TableHead>Message</TableHead><TableHead>To</TableHead><TableHead>Status</TableHead><TableHead>Detail</TableHead>{canAct && <TableHead />}</TableRow>
        </TableHeader>
        <TableBody>
          {items.map(p => (
            <TableRow key={p.id} data-testid="alert-problem-row">
              <TableCell className="whitespace-nowrap">{formatTime(p.createdAt)}<div className="text-xs text-muted-foreground">{timeAgo(p.createdAt)}</div></TableCell>
              <TableCell>{alertKindLabel(p.kind)}{p.employeeName ? <div className="text-xs text-muted-foreground">{p.employeeName}</div> : null}</TableCell>
              <TableCell>{p.recipientType === 'DIRECTOR' ? 'Director' : p.recipientType === 'HM' ? 'H.M.' : 'Employee'}</TableCell>
              <TableCell>{p.status === 'FAILED' ? <Badge variant="destructive">Failed</Badge> : <Badge variant="warning">Retrying ({p.attempts})</Badge>}</TableCell>
              <TableCell className="max-w-xs text-xs text-muted-foreground">{p.lastError ?? '—'}</TableCell>
              {canAct && <TableCell><AlertButtons alert={p} /></TableCell>}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ── Leave and permission today (data comes with the dashboard, so these need no request of their own) ──

export function OnLeaveList({ items }: { items: OnLeaveItem[] }) {
  if (items.length === 0) return <Empty>Nobody is on approved leave today.</Empty>;
  const away = items.filter(i => !i.halfDay).length;
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        Approved leave for today: {away} away for the whole day{items.length > away ? `, ${items.length - away} on a half-day (still expected to check in for the rest of the day)` : ''}.
        Only decisions count; requests still waiting for the Director are not shown here.
      </p>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Campus</TableHead><TableHead>Leave</TableHead><TableHead>Dates</TableHead></TableRow></TableHeader>
          <TableBody>
            {items.map(i => (
              <TableRow key={`${i.employeeId}:${i.startDate}`} data-testid="onleave-row">
                <TableCell>
                  <Link href={`/attendance/employees/${i.employeeId}`} className="font-medium hover:underline">{i.employeeName}</Link>
                  <span className="ml-2 text-xs text-muted-foreground">{i.employeeCode}</span>
                </TableCell>
                <TableCell>{i.campusName}</TableCell>
                <TableCell>
                  {i.leaveType}
                  {i.halfDay && <Badge variant="outline" className="ml-2">{i.dayMode === 'FIRST_HALF' ? 'Morning half' : 'Afternoon half'}</Badge>}
                </TableCell>
                <TableCell className="whitespace-nowrap text-sm">
                  {i.startDate === i.endDate ? 'Today only' : `${dayMonth(i.startDate)} to ${dayMonth(i.endDate)}`}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

export function PermissionsList({ items, nowMinutes }: { items: PermissionToday[]; nowMinutes: number }) {
  if (items.length === 0) return <Empty>No approved permissions today.</Empty>;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Campus</TableHead><TableHead>Time</TableHead><TableHead>Reason</TableHead></TableRow></TableHeader>
        <TableBody>
          {items.map(p => (
            <TableRow key={`${p.employeeId}:${p.startTime}`} data-testid="permission-row">
              <TableCell>
                <Link href={`/attendance/employees/${p.employeeId}`} className="font-medium hover:underline">{p.employeeName}</Link>
                <span className="ml-2 text-xs text-muted-foreground">{p.employeeCode}</span>
              </TableCell>
              <TableCell>{p.campusName}</TableCell>
              <TableCell className="whitespace-nowrap">
                {permissionRange(p)}
                {permissionActive(p, nowMinutes) && <Badge variant="warning" className="ml-2">Away now</Badge>}
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">{p.reason}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
