import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Pencil, Plus, Timer, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { adminDelete, adminGet, adminPost, describeWeekdays, shiftStatuses, todayIst, WEEKDAYS, type Campus, type Shift, type ShiftGroup, type ShiftsReply } from './api';
import { HalfDayDialog } from './half-day-dialog';
import { startsText } from './half-day-helpers';
import { ShiftEditDialog } from './shift-edit';
import { GroupBar } from './shift-groups-ui';
import { errorText, keys, settingValue, useCampuses, useMe, useRefresh, useSettings } from './use-attendance';

const PRESETS = [
  { label: 'Mon–Fri', days: [1, 2, 3, 4, 5] },
  { label: 'Mon–Sat', days: [1, 2, 3, 4, 5, 6] },
];

function ShiftDialog(props: { campus: Campus; defaultGrace: number; groupId: number | null; groupName: string | null; onClose(): void }) {
  const { campus, defaultGrace, groupId, groupName, onClose } = props;
  const { toast } = useToast();
  const refresh = useRefresh();
  const [loginTime, setLoginTime] = useState('09:00');
  const [logoutTime, setLogoutTime] = useState('16:00');
  const [grace, setGrace] = useState(String(defaultGrace));
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [from, setFrom] = useState(todayIst());
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => adminPost(`/campuses/${campus.id}/shifts`, {
      loginTime, logoutTime, graceMinutes: grace, weekdays: days, effectiveFrom: from, groupId,
    }),
    onSuccess: () => {
      refresh(keys.shifts(campus.id), keys.campuses, keys.shiftGroups(campus.id));
      toast({ title: 'Shift added' });
      onClose();
    },
    onError: e => setError(errorText(e)),
  });

  const toggle = (day: number) => setDays(d => (d.includes(day) ? d.filter(x => x !== day) : [...d, day]));

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a shift for {campus.name}{groupName ? `, ${groupName}` : ''}</DialogTitle>
          <DialogDescription>
            A shift applies from its start date. Changing a shift never changes attendance that is already recorded.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); save.mutate(); }}>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="shift-in">Login time</Label>
              <Input id="shift-in" type="time" value={loginTime} onChange={e => setLoginTime(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="shift-out">Logout time</Label>
              <Input id="shift-out" type="time" value={logoutTime} onChange={e => setLogoutTime(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="shift-grace">Grace (minutes)</Label>
              <Input id="shift-grace" inputMode="numeric" value={grace} onChange={e => setGrace(e.target.value)} />
            </div>
          </div>
          <p className="-mt-2 text-xs text-muted-foreground">
            On time means up to login time plus grace. With 09:00 and 10 minutes, 9:10 is on time and 9:11 is late.
          </p>

          <div className="space-y-2">
            <Label>Working days</Label>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Working days">
              {WEEKDAYS.map(d => (
                <button
                  key={d.value} type="button" onClick={() => toggle(d.value)} aria-pressed={days.includes(d.value)}
                  className={cn('h-10 min-w-12 rounded-md border px-3 text-sm font-medium transition-colors',
                    days.includes(d.value) ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent')}
                >{d.short}</button>
              ))}
            </div>
            <div className="flex gap-2">
              {PRESETS.map(p => <Button key={p.label} type="button" variant="outline" size="sm" onClick={() => setDays(p.days)}>{p.label}</Button>)}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="shift-from">Starts on</Label>
            <Input id="shift-from" type="date" value={from} onChange={e => setFrom(e.target.value)} required />
          </div>

          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Add shift'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ShiftsTab() {
  const { toast } = useToast();
  const refresh = useRefresh();
  const campuses = useCampuses();
  const settings = useSettings();
  const [campusId, setCampusId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [halfDay, setHalfDay] = useState(false);
  const [toDelete, setToDelete] = useState<Shift | null>(null);
  const [editing, setEditing] = useState<Shift | null>(null);
  const me = useMe();
  const isDirector = me.data?.role === 'DIRECTOR';
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (campusId === null && campuses.data && campuses.data.length > 0) setCampusId(campuses.data[0].id);
  }, [campuses.data, campusId]);

  const campus = campuses.data?.find(c => c.id === campusId) ?? null;
  const shifts = useQuery({
    queryKey: keys.shifts(campusId ?? 0),
    queryFn: () => adminGet<ShiftsReply>(`/campuses/${campusId}/shifts`),
    enabled: campusId !== null, retry: false,
  });
  const groups = useQuery({
    queryKey: keys.shiftGroups(campusId ?? 0), enabled: campusId !== null, retry: false,
    queryFn: async () => (await adminGet<{ groups: ShiftGroup[] }>(`/campuses/${campusId}/shift-groups`)).groups,
  });
  const [groupId, setGroupId] = useState<number | null>(null);
  // The chosen timetable; until one is chosen (or if it was deleted) the campus's default one.
  const group = groups.data?.find(g => g.id === groupId) ?? groups.data?.find(g => g.isDefault) ?? null;
  const shownShifts = useMemo(() => (shifts.data?.shifts ?? []).filter(s => !group || s.groupId === undefined || s.groupId === group.id), [shifts.data, group]);
  const statuses = useMemo(() => shiftStatuses(shownShifts, shifts.data?.today ?? todayIst()), [shownShifts, shifts.data]);
  const defaultGrace = settingValue(settings.data, 'default_grace_minutes', 10);

  const remove = useMutation({
    mutationFn: (shift: Shift) => adminDelete(`/shifts/${shift.id}`),
    onSuccess: () => { refresh(keys.shifts(campusId ?? 0), keys.campuses); toast({ title: 'Shift removed' }); setToDelete(null); },
    onError: e => setDeleteError(errorText(e)),
  });

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="text-lg">Shifts</CardTitle>
          <CardDescription>Login and logout times, grace and working days, set separately for each campus.</CardDescription>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {isDirector && <Button variant="outline" onClick={() => setHalfDay(true)} disabled={!campus} data-testid="half-day-button"><Timer className="mr-2 h-4 w-4" />Half-day timings</Button>}
          <Button onClick={() => setAdding(true)} disabled={!campus}><Plus className="mr-2 h-4 w-4" />Add shift</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {campuses.isLoading ? <Skeleton className="h-32 w-full" /> : (campuses.data?.length ?? 0) === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Add a campus first (Campuses tab), then set its shift here.</p>
        ) : (
          <>
            <div className="max-w-xs space-y-1.5">
              <Label>Campus</Label>
              <Select value={campusId === null ? undefined : String(campusId)} onValueChange={v => setCampusId(Number(v))}>
                <SelectTrigger aria-label="Campus"><SelectValue placeholder="Choose a campus" /></SelectTrigger>
                <SelectContent>
                  {campuses.data!.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {(groups.data?.length ?? 0) > 0 && campusId !== null && (
              <GroupBar campusId={campusId} groups={groups.data!} selectedId={group?.id ?? null} onSelect={setGroupId} isDirector={isDirector}
                onChanged={() => { refresh(keys.shiftGroups(campusId), keys.shifts(campusId), keys.campuses); setGroupId(null); }} />
            )}

            {shifts.isLoading ? <Skeleton className="h-24 w-full" /> : shifts.isError ? (
              <Alert variant="destructive"><AlertDescription>{errorText(shifts.error)}</AlertDescription></Alert>
            ) : shownShifts.length === 0 ? (
              <Alert><AlertDescription>
                {group && !group.isDefault ? `${group.name} has no shift yet. Add its shift, then assign people to it from the Employees tab.` : `${campus?.name} has no shift yet.`} Until one is added, check-ins are recorded as &quot;no shift&quot; and flagged for review, never as late.
              </AlertDescription></Alert>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Starts on</TableHead><TableHead>Login</TableHead><TableHead>Logout</TableHead>
                      <TableHead>Grace</TableHead><TableHead>Days</TableHead><TableHead>Status</TableHead><TableHead className="w-12" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shownShifts.map(s => (
                      <TableRow key={s.id}>
                        <TableCell>{startsText(s)}</TableCell>
                        <TableCell>{s.loginTime}</TableCell>
                        <TableCell>{s.logoutTime}</TableCell>
                        <TableCell>{s.graceMinutes} min</TableCell>
                        <TableCell>{describeWeekdays(s.weekdays)}</TableCell>
                        <TableCell>
                          {s.halfDay && <Badge variant="warning" className="mr-1.5" data-testid="half-day-badge">Half day</Badge>}
                          {statuses[s.id] === 'CURRENT' ? <Badge variant="success">In use</Badge>
                            : statuses[s.id] === 'UPCOMING' ? <Badge variant="outline">Upcoming</Badge>
                              : <Badge variant="secondary">{s.halfDay ? 'Done' : 'Replaced'}</Badge>}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {isDirector && statuses[s.id] !== 'PAST' && !s.halfDay && (
                            <Button variant="ghost" size="icon" aria-label={`Edit the shift from ${s.effectiveFrom}`} onClick={() => setEditing(s)}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                          )}
                          {statuses[s.id] === 'UPCOMING' && (
                            <Button variant="ghost" size="icon" aria-label="Remove this upcoming shift" onClick={() => { setDeleteError(null); setToDelete(s); }}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {isDirector
                ? 'Use the pencil to change a shift. One that has not started is edited directly. One that has started is changed from a date you choose, and its old times stay for the dates before, so recorded attendance never changes.'
                : 'Only the Director can change shift timings. To change a shift, add a new one with a later start date.'}
            </p>
          </>
        )}
      </CardContent>

      {halfDay && campus && campuses.data && (
        <HalfDayDialog campuses={campuses.data} campusId={campus.id} onClose={() => setHalfDay(false)}
          current={shownShifts.find(s => !s.halfDay && statuses[s.id] === 'CURRENT') ?? null} />
      )}
      {adding && campus && <ShiftDialog campus={campus} defaultGrace={defaultGrace} groupId={group?.id ?? null} groupName={group?.name ?? null} onClose={() => setAdding(false)} />}
      {editing && campus && (
        <ShiftEditDialog key={editing.id} campus={campus} shift={editing} lock={shifts.data?.locks?.[editing.id]} today={shifts.data?.today ?? todayIst()}
          onClose={() => setEditing(null)}
          onSaved={() => { refresh(keys.shifts(campusId ?? 0), keys.campuses); setEditing(null); }} />
      )}

      <AlertDialog open={toDelete !== null} onOpenChange={o => { if (!o) setToDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this upcoming shift?</AlertDialogTitle>
            <AlertDialogDescription>
              The shift starting {toDelete?.effectiveFrom} has not begun yet, so removing it changes no recorded attendance.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && <Alert variant="destructive"><AlertDescription>{deleteError}</AlertDescription></Alert>}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={e => { e.preventDefault(); if (toDelete) remove.mutate(toDelete); }} disabled={remove.isPending}>
              {remove.isPending ? 'Removing…' : 'Remove shift'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
