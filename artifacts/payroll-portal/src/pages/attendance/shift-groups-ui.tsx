import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { adminDelete, adminGet, adminPost, adminPut, todayIst, type AssignPreview, type EmployeeRow, type EmployeeShifts, type ShiftGroup } from './api';
import { ChangeReview } from './shift-edit';
import { assignBody, assignCampus, assignSaveState, defaultAssignDates, groupLine, type AssignForm } from './shift-groups-helpers';
import { errorText, keys } from './use-attendance';

// ── The row of timetables on the Shifts tab ───────────────────────────────────
function GroupNameDialog({ campusId, group, onClose, onDone }: { campusId: number; group: ShiftGroup | null; onClose(): void; onDone(): void }) {
  const { toast } = useToast();
  const [name, setName] = useState(group?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => (group ? adminPut(`/shift-groups/${group.id}`, { name }) : adminPost(`/campuses/${campusId}/shift-groups`, { name })),
    onSuccess: () => { toast({ title: group ? 'Shift group renamed' : 'Shift group created', description: name }); onDone(); },
    onError: e => setError(errorText(e)),
  });
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{group ? 'Rename shift group' : 'New shift group'}</DialogTitle>
          <DialogDescription>{group ? 'The new name shows everywhere straight away.' : 'A shift group is a named timetable for part of the staff, for example Morning B. Add its shift next, then assign people to it.'}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); setError(null); save.mutate(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="group-name">Name</Label>
            <Input id="group-name" value={name} onChange={e => setName(e.target.value)} maxLength={40} autoFocus placeholder="Morning B" />
          </div>
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || !name.trim()}>{save.isPending ? 'Saving…' : group ? 'Rename' : 'Create'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The timetables of one campus as buttons, with create, rename and delete (Director only). */
export function GroupBar(props: { campusId: number; groups: ShiftGroup[]; selectedId: number | null; onSelect(id: number): void; isDirector: boolean; onChanged(): void }) {
  const { campusId, groups, selectedId, onSelect, isDirector, onChanged } = props;
  const { toast } = useToast();
  const [dialog, setDialog] = useState<'new' | 'rename' | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const selected = groups.find(g => g.id === selectedId) ?? null;
  const remove = useMutation({
    mutationFn: () => adminDelete(`/shift-groups/${selected!.id}`),
    onSuccess: () => { toast({ title: 'Shift group deleted' }); onChanged(); },
    onError: e => setDeleteError(errorText(e)),
  });

  return (
    <div className="space-y-2" data-testid="group-bar">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Shift groups">
        {groups.map(g => (
          <button key={g.id} type="button" onClick={() => onSelect(g.id)} aria-pressed={g.id === selectedId}
            className={cn('rounded-md border px-3 py-1.5 text-left text-sm transition-colors', g.id === selectedId ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent')}>
            <span className="font-medium">{g.name}</span>{g.isDefault && <Badge variant="secondary" className="ml-2">Default</Badge>}
            <span className="block text-xs opacity-80">{groupLine(g)}</span>
          </button>
        ))}
        {isDirector && <Button type="button" variant="outline" size="sm" onClick={() => setDialog('new')}><Plus className="mr-1 h-4 w-4" />New shift group</Button>}
      </div>
      {isDirector && selected && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Button type="button" variant="ghost" size="sm" onClick={() => setDialog('rename')}><Pencil className="mr-1 h-3.5 w-3.5" />Rename</Button>
          {!selected.isDefault && (
            <Button type="button" variant="ghost" size="sm" onClick={() => { setDeleteError(null); remove.mutate(); }} disabled={remove.isPending}><Trash2 className="mr-1 h-3.5 w-3.5" />Delete this group</Button>
          )}
          {deleteError && <span className="text-destructive">{deleteError}</span>}
        </div>
      )}
      {dialog && <GroupNameDialog campusId={campusId} group={dialog === 'rename' ? selected : null} onClose={() => setDialog(null)} onDone={() => { setDialog(null); onChanged(); }} />}
    </div>
  );
}

// ── Assigning several people to a timetable ──────────────────────────────────
export function AssignShiftDialog({ employees, onClose, onDone }: { employees: EmployeeRow[]; onClose(): void; onDone(): void }) {
  const { toast } = useToast();
  const campusProblem = assignCampus(employees);
  const campusId = campusProblem.campusId;
  const groups = useQuery({
    queryKey: keys.shiftGroups(campusId ?? 0), enabled: campusId !== null, retry: false,
    queryFn: async () => (await adminGet<{ groups: ShiftGroup[] }>(`/campuses/${campusId}/shift-groups`)).groups,
  });
  const today = todayIst();
  const [form, setForm] = useState<AssignForm>({ groupId: '', temporary: false, ...defaultAssignDates(today) });
  const [preview, setPreview] = useState<{ form: AssignForm; value: AssignPreview } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof AssignForm>(key: K, value: AssignForm[K]) => { setForm(f => ({ ...f, [key]: value })); setAcknowledged(false); };

  const current = preview && JSON.stringify(preview.form) === JSON.stringify(form) ? preview.value : null;
  const state = assignSaveState(current, acknowledged);
  const ids = employees.map(e => e.id);

  const review = useMutation({
    mutationFn: () => adminPost<AssignPreview>('/shift-assignments/preview', assignBody(form, ids)),
    onSuccess: value => { setPreview({ form, value }); setAcknowledged(false); setError(null); },
    onError: e => setError(errorText(e)),
  });
  const save = useMutation({
    mutationFn: () => adminPost<{ changed: number }>('/shift-assignments', { ...assignBody(form, ids), confirm: acknowledged }),
    onSuccess: r => { toast({ title: `${r.changed} ${r.changed === 1 ? 'person' : 'people'} moved to ${current?.group.name ?? 'the shift'}` }); onDone(); },
    onError: e => { setError(errorText(e)); setPreview(null); },
  });

  return (
    <Dialog open onOpenChange={o => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Assign {employees.length} {employees.length === 1 ? 'person' : 'people'} to a shift</DialogTitle>
          <DialogDescription>{employees.slice(0, 6).map(e => e.employeeName).join(', ')}{employees.length > 6 ? ` and ${employees.length - 6} more` : ''}</DialogDescription>
        </DialogHeader>
        {campusProblem.problem ? <Alert variant="destructive"><AlertDescription>{campusProblem.problem}</AlertDescription></Alert> : (
          <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); review.mutate(); }}>
            <div className="space-y-1.5">
              <Label htmlFor="as-group">Shift group</Label>
              <Select value={form.groupId || undefined} onValueChange={v => set('groupId', v)}>
                <SelectTrigger id="as-group" aria-label="Shift group"><SelectValue placeholder={groups.isLoading ? 'Loading…' : 'Choose a shift group'} /></SelectTrigger>
                <SelectContent>{(groups.data ?? []).map(g => <SelectItem key={g.id} value={String(g.id)}>{g.name}{g.isDefault ? ' (default)' : ''}{g.shiftCount === 0 ? ' - no shift yet' : ''}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-3">
              <Switch id="as-temp" checked={form.temporary} onCheckedChange={v => set('temporary', v)} />
              <Label htmlFor="as-temp">Only for a while (they go back by themselves afterwards)</Label>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="as-from">{form.temporary ? 'From' : 'Starting on'}</Label><Input id="as-from" type="date" min={today} value={form.startDate} onChange={e => set('startDate', e.target.value)} required /></div>
              {form.temporary && <div className="space-y-1.5"><Label htmlFor="as-to">Until (last day)</Label><Input id="as-to" type="date" min={form.startDate} value={form.endDate} onChange={e => set('endDate', e.target.value)} required /></div>}
            </div>
            {!form.temporary && <p className="-mt-2 text-xs text-muted-foreground">Permanent: it lasts until you change it again.</p>}

            {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
            {current && (
              <>
                <ChangeReview preview={current} acknowledged={acknowledged} onAcknowledge={setAcknowledged} />
                {current.willChange.length > 0 && (
                  <div className="text-sm" data-testid="assign-changes">
                    <p className="font-medium">Will change ({current.willChange.length})</p>
                    <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5 text-muted-foreground">{current.willChange.map(w => <li key={w.employeeId}>{w.name}: {w.from} to {current.group.name}</li>)}</ul>
                  </div>
                )}
                {current.skipped.length > 0 && (
                  <div className="text-sm" data-testid="assign-skipped">
                    <p className="font-medium">Left alone ({current.skipped.length})</p>
                    <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5 text-muted-foreground">{current.skipped.map(s => <li key={s.employeeId}>{s.name}: {s.reason}</li>)}</ul>
                  </div>
                )}
              </>
            )}
            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
              {!current && <Button type="submit" disabled={review.isPending || !form.groupId}>{review.isPending ? 'Checking…' : 'Review the change'}</Button>}
              {current && (
                <>
                  <Button type="submit" variant="outline" disabled={review.isPending}>Review again</Button>
                  <Button type="button" disabled={!state.canSave || save.isPending} title={state.reason ?? undefined} onClick={() => { setError(null); save.mutate(); }} data-testid="save-assignment">
                    {save.isPending ? 'Saving…' : 'Save'}
                  </Button>
                </>
              )}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── One person's timetable (inside the employee's Set up screen) ─────────────
export function EmployeeShiftSection({ employeeId, isDirector }: { employeeId: number; isDirector: boolean }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const data = useQuery({ queryKey: keys.employeeShifts(employeeId), retry: false, queryFn: () => adminGet<EmployeeShifts>(`/employees/${employeeId}/shifts`) });
  const [error, setError] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (id: number) => adminDelete(`/shift-assignments/${id}`),
    onSuccess: () => { toast({ title: 'Planned change removed' }); void client.invalidateQueries({ queryKey: keys.employeeShifts(employeeId) }); void client.invalidateQueries({ queryKey: ['attendance', 'employees'] }); },
    onError: e => setError(errorText(e)),
  });
  const rows = data.data?.assignments ?? [];

  return (
    <section className="space-y-3 border-t pt-4" data-testid="employee-shift-section">
      <div>
        <h3 className="text-sm font-semibold">Shift</h3>
        <p className="text-xs text-muted-foreground">Which timetable this person follows. To change it, tick them on the Employees list and use Assign to shift.</p>
      </div>
      {data.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : data.isError ? <Alert variant="destructive"><AlertDescription>{errorText(data.error)}</AlertDescription></Alert> : (
        <>
          <p className="text-sm">{data.data?.current ? <>Follows <span className="font-medium">{data.data.current.groupName}</span>{data.data.current.temporary && <Badge variant="outline" className="ml-2">Temporary swap</Badge>}</> : 'No campus yet, so no timetable.'}</p>
          {rows.length > 0 && (
            <ul className="space-y-2">
              {rows.map(a => (
                <li key={a.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                  <span>
                    <span className="font-medium">{a.groupName}</span> <Badge variant={a.kind === 'TEMPORARY' ? 'outline' : 'default'}>{a.kind === 'TEMPORARY' ? 'Temporary' : 'Permanent'}</Badge>
                    <span className="block text-xs text-muted-foreground">From {a.startDate}{a.endDate ? ` to ${a.endDate}` : ''}{a.upcoming ? ' (not started)' : ''}</span>
                  </span>
                  {isDirector && a.upcoming && <Button variant="ghost" size="icon" aria-label={`Remove the change to ${a.groupName} from ${a.startDate}`} onClick={() => { setError(null); remove.mutate(a.id); }} disabled={remove.isPending}><Trash2 className="h-4 w-4" /></Button>}
                </li>
              ))}
            </ul>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </>
      )}
    </section>
  );
}
