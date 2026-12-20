import { lengthText } from './permission-helpers';
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { adminGet, adminPost, type EmployeeRow } from './api';
import { permissionKeys } from './permission-requests-api';
import { errorText, useRefresh } from './use-attendance';

/** "30 minutes", "1 hour 15 minutes". */
export const minutesText = (minutes: number): string => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h > 0 ? `${h} hour${h === 1 ? '' : 's'}` : '', m > 0 || h === 0 ? `${m} minute${m === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ');
};

/** What is still missing before the times can be checked, in words. */
export const missingForPermission = (f: { employee: boolean; date: boolean; start: boolean; end: boolean }): string => {
  const parts = [!f.employee && 'an employee', !f.date && 'a date', !f.start && 'a start time', !f.end && 'an end time'].filter(Boolean) as string[];
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
};

/** Enter a permission for an employee, for example for a time that has passed. It still waits for the Director's decision. */
export function PermissionEntryDialog({ onClose }: { onClose(): void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [search, setSearch] = useState('');
  const [employee, setEmployee] = useState<EmployeeRow | null>(null);
  const [form, setForm] = useState({ date: '', startTime: '', endTime: '', reason: '' });
  const [preview, setPreview] = useState<{ plan: { minutes: number }; charge?: { text: string; usedMinutes: number; thisMinutes: number; freeMinutes: number } | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());   // one key per attempt, so a double click saves once

  const matches = useQuery({
    queryKey: ['leave', 'permission-entry-employees', search],
    queryFn: async () => (await adminGet<{ employees: EmployeeRow[] }>(`/employees?status=ACTIVE&limit=6&search=${encodeURIComponent(search.trim())}`)).employees,
    enabled: employee === null && search.trim().length >= 2,
    retry: false,
  });

  const body = () => ({ employeeId: employee?.id, date: form.date, startTime: form.startTime, endTime: form.endTime });
  const ready = employee !== null && form.date !== '' && form.startTime !== '' && form.endTime !== '';
  const changed = (patch: Partial<typeof form>) => { setForm(f => ({ ...f, ...patch })); setPreview(null); setError(null); };

  const check = useMutation({
    mutationFn: () => adminPost<{ plan: { minutes: number }; charge?: { text: string; usedMinutes: number; thisMinutes: number; freeMinutes: number } | null }>('/leave/permissions/preview', body()),
    onSuccess: r => { setPreview(r); setError(null); },
    onError: e => { setPreview(null); setError(errorText(e)); },
  });
  const save = useMutation({
    mutationFn: () => adminPost('/leave/permissions', { ...body(), reason: form.reason, idempotencyKey: key }),
    onSuccess: () => {
      refresh(permissionKeys.all);
      toast({ title: 'Permission entered', description: `${employee?.employeeName}: waiting for the Director's decision.` });
      onClose();
    },
    onError: e => { setError(errorText(e)); setKey(crypto.randomUUID()); },
  });

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="permission-entry-dialog">
        <DialogHeader>
          <DialogTitle>Enter permission for an employee</DialogTitle>
          <DialogDescription>Use this for a permission the employee could not request themselves, such as a time that has already passed. The Director still has to approve it.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="pentry-employee">Employee</Label>
            {employee ? (
              <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span>{employee.employeeName} <span className="text-muted-foreground">({employee.employeeCode})</span></span>
                <Button size="sm" variant="ghost" onClick={() => { setEmployee(null); setPreview(null); }}>Change</Button>
              </div>
            ) : (
              <>
                <Input id="pentry-employee" placeholder="Type a name or code" value={search} onChange={e => setSearch(e.target.value)} />
                {(matches.data ?? []).length > 0 && (
                  <ul className="rounded-md border">
                    {matches.data!.map(e => (
                      <li key={e.id}>
                        <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { setEmployee(e); setSearch(''); setPreview(null); }}>
                          {e.employeeName} <span className="text-muted-foreground">({e.employeeCode})</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {matches.data && matches.data.length === 0 && <p className="text-xs text-muted-foreground">No active employee matches.</p>}
              </>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pentry-date">Date</Label>
            <Input id="pentry-date" type="date" value={form.date} onChange={e => changed({ date: e.target.value })} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="pentry-start">From</Label>
              <Input id="pentry-start" type="time" value={form.startTime} onChange={e => changed({ startTime: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pentry-end">To</Label>
              <Input id="pentry-end" type="time" value={form.endTime} onChange={e => changed({ endTime: e.target.value })} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pentry-reason">Reason</Label>
            <Textarea id="pentry-reason" rows={2} maxLength={500} value={form.reason} onChange={e => { setForm(f => ({ ...f, reason: e.target.value })); setError(null); }} />
          </div>

          {preview && (
            <div className="space-y-2">
              <Alert><AlertDescription><strong>{minutesText(preview.plan.minutes)}</strong>, within the employee&apos;s working hours. Nothing is saved until you press Enter permission.</AlertDescription></Alert>
              {preview.charge && (
                <div className="rounded-md border border-amber-500/60 bg-amber-500/10 p-3 text-sm" data-testid="over-limit-preview">
                  <p className="font-semibold">Warning: over the month&apos;s free permission time</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    <li>Free time: {lengthText(preview.charge.freeMinutes)} a month</li>
                    <li>Used so far: {lengthText(preview.charge.usedMinutes)}</li>
                    <li>With this request: {lengthText(preview.charge.usedMinutes + preview.charge.thisMinutes)}</li>
                  </ul>
                  <p className="mt-2 font-medium">If approved, {preview.charge.text}.</p>
                </div>
              )}
            </div>
          )}
          {error && <Alert variant="destructive"><AlertDescription className="whitespace-pre-line">{error}</AlertDescription></Alert>}
        </div>
        {!ready && <p className="text-sm text-muted-foreground" data-testid="check-hint">To check the times, choose {missingForPermission({ employee: employee !== null, date: form.date !== '', start: form.startTime !== '', end: form.endTime !== '' })}.</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="secondary" disabled={!ready || check.isPending} onClick={() => check.mutate()}>{check.isPending ? 'Checking…' : 'Check the times'}</Button>
          <Button disabled={!ready || form.reason.trim() === '' || save.isPending} onClick={() => { setError(null); save.mutate(); }}>{save.isPending ? 'Saving…' : 'Enter permission'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
