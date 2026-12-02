import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { adminGet, adminPost, adminPut, createEmployee, todayIst, type Campus, type PayrollPeople, type PayrollPerson } from './api';
import { addableCodes, bulkSummary, filterPeople, personLine, runLabel, type BulkResult } from './payroll-people-helpers';
import { errorText, keys, useRefresh } from './use-attendance';

const NO_CAMPUS = 'none';
export const payrollPeopleKey = ['attendance', 'payroll-people'] as const;

export function usePayrollPeople() {
  return useQuery({
    queryKey: payrollPeopleKey,
    queryFn: () => adminGet<PayrollPeople>('/payroll-people'),
    retry: false, staleTime: 60_000,
  });
}

/** Search box and list of the latest payroll's people. Picking one fills the Add employee form. */
export function PayrollPicker(props: { onPick(person: PayrollPerson): void; onSeveral(): void }) {
  const people = usePayrollPeople();
  const [search, setSearch] = useState('');
  const data = people.data;
  const shown = useMemo(() => filterPeople(data?.people ?? [], search), [data, search]);

  if (people.isLoading) return <p className="text-sm text-muted-foreground">Loading people from payroll…</p>;
  if (people.isError || !data) return null;                       // the manual form below still works
  if (!data.run || data.people.length === 0) {
    return <p className="text-sm text-muted-foreground">No payroll has been uploaded yet, so there is nobody to pick from. Type the details below.</p>;
  }

  return (
    <div className="space-y-2 rounded-md border bg-muted/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="payroll-search">Pick from {runLabel(data.run)} payroll</Label>
        <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={props.onSeveral}>Add several at once</Button>
      </div>
      <Input id="payroll-search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name or code" autoComplete="off" />
      <ul className="max-h-48 divide-y overflow-y-auto rounded-md border bg-background text-sm" aria-label="People in payroll">
        {shown.length === 0 && <li className="px-3 py-2 text-muted-foreground">Nobody matches.</li>}
        {shown.map(p => (
          <li key={p.employeeCode}>
            <button type="button" disabled={p.alreadyAdded} onClick={() => props.onPick(p)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent">
              <span className="min-w-0">
                <span className="block truncate font-medium">{p.employeeName}</span>
                <span className="block truncate text-xs text-muted-foreground">{personLine(p)}</span>
              </span>
              {p.alreadyAdded && <Badge variant="secondary">Already added</Badge>}
            </button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Details are copied from payroll. You can change anything before saving.</p>
    </div>
  );
}

/** Add one person the same way the Add employee form does: details, WhatsApp number, then campus. */
async function addOne(person: PayrollPerson, campusId: number | null): Promise<string[]> {
  const employee = await createEmployee({
    employeeCode: person.employeeCode, employeeName: person.employeeName, designation: person.designation,
    branch: person.branch, mobileNumber: person.mobileNumber,
  });
  const problems: string[] = [];
  if (person.mobileNumber) {
    try { await adminPut(`/employees/${employee.id}/registration`, { whatsapp: person.mobileNumber, attendanceApplicable: true }); }
    catch (e) { problems.push(`WhatsApp number: ${errorText(e)}`); }
  }
  if (campusId !== null) {
    try { await adminPost(`/employees/${employee.id}/assignments`, { campusId, kind: 'PRIMARY', startDate: todayIst() }); }
    catch (e) { problems.push(`Campus: ${errorText(e)}`); }
  }
  return problems;
}

/** Tick any number of people from the latest payroll and add them in one go. */
export function AddFromPayrollDialog(props: { campuses: Campus[]; onClose(): void }) {
  const { campuses, onClose } = props;
  const { toast } = useToast();
  const refresh = useRefresh();
  const people = usePayrollPeople();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [campusFor, setCampusFor] = useState<Record<string, string>>({});
  const [result, setResult] = useState<BulkResult | null>(null);

  const all = people.data?.people ?? [];
  const shown = useMemo(() => filterPeople(all, search), [all, search]);
  const activeCampuses = campuses.filter(c => c.isActive);
  const campusOf = (p: PayrollPerson) => campusFor[p.employeeCode] ?? (p.suggestedCampusId !== null ? String(p.suggestedCampusId) : NO_CAMPUS);

  const toggle = (code: string, on: boolean) => setSelected(prev => { const next = new Set(prev); if (on) next.add(code); else next.delete(code); return next; });

  const run = useMutation({
    mutationFn: async (): Promise<BulkResult> => {
      const out: BulkResult = { added: 0, incomplete: [], failed: [] };
      for (const person of all.filter(p => selected.has(p.employeeCode) && !p.alreadyAdded)) {
        const campus = campusOf(person);
        try {
          const problems = await addOne(person, campus === NO_CAMPUS ? null : Number(campus));
          if (problems.length === 0) out.added += 1; else out.incomplete.push({ name: person.employeeName, problems });
        } catch (e) {
          out.failed.push({ name: person.employeeName, reason: errorText(e) });
        }
      }
      return out;
    },
    onSuccess: out => {
      refresh(['attendance', 'employees'], keys.campuses);
      void people.refetch();
      setSelected(new Set());
      setResult(out);
      toast({ title: bulkSummary(out), variant: out.failed.length || out.incomplete.length ? 'destructive' : undefined });
    },
  });

  return (
    <Dialog open onOpenChange={o => { if (!o && !run.isPending) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add several employees from payroll</DialogTitle>
          <DialogDescription>
            {people.data?.run ? `From the ${runLabel(people.data.run)} payroll. ` : ''}
            Tick the people to add. Their payroll details are used, and the campus is matched by branch name when it can be.
          </DialogDescription>
        </DialogHeader>

        {people.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : people.isError ? (
          <Alert variant="destructive"><AlertDescription>{errorText(people.error)}</AlertDescription></Alert>
        ) : all.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payroll has been uploaded yet.</p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name or code" aria-label="Search payroll people" />
              <Button type="button" variant="outline" size="sm" onClick={() => setSelected(prev => new Set([...prev, ...addableCodes(shown)]))}>Select all shown</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>Clear</Button>
            </div>
            <ul className="max-h-[50dvh] divide-y overflow-y-auto rounded-md border text-sm" aria-label="People in payroll">
              {shown.length === 0 && <li className="px-3 py-2 text-muted-foreground">Nobody matches.</li>}
              {shown.map(p => (
                <li key={p.employeeCode} className={`flex flex-wrap items-center gap-3 px-3 py-2 ${p.alreadyAdded ? 'opacity-50' : ''}`}>
                  <Checkbox id={`pp-${p.employeeCode}`} checked={selected.has(p.employeeCode)} disabled={p.alreadyAdded}
                    onCheckedChange={v => toggle(p.employeeCode, v === true)} aria-label={`Select ${p.employeeName}`} />
                  <Label htmlFor={`pp-${p.employeeCode}`} className="min-w-0 flex-1 cursor-pointer font-normal">
                    <span className="block truncate font-medium">{p.employeeName}</span>
                    <span className="block truncate text-xs text-muted-foreground">{personLine(p)}{p.mobileNumber ? '' : ' · no mobile number'}</span>
                  </Label>
                  {p.alreadyAdded ? <Badge variant="secondary">Already added</Badge> : (
                    <Select value={campusOf(p)} onValueChange={v => setCampusFor(prev => ({ ...prev, [p.employeeCode]: v }))}>
                      <SelectTrigger className="w-44" aria-label={`Campus for ${p.employeeName}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_CAMPUS}>No campus yet</SelectItem>
                        {activeCampuses.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {result && (
          <Alert role="status">
            <AlertDescription>
              <p className="font-medium">{bulkSummary(result)}</p>
              {result.incomplete.map(i => <p key={i.name} className="text-xs">{i.name}: {i.problems.join(' · ')}. Open &quot;Set up&quot; on the employee to finish.</p>)}
              {result.failed.map(f => <p key={f.name} className="text-xs text-destructive">{f.name}: {f.reason}</p>)}
            </AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={run.isPending}>{result ? 'Close' : 'Cancel'}</Button>
          <Button type="button" onClick={() => run.mutate()} disabled={selected.size === 0 || run.isPending}>
            {run.isPending ? 'Adding…' : `Add ${selected.size} selected`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
