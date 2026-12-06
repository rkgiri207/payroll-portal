import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, Pencil, Search, TrendingUp } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { IncrementDialog } from './increment-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { calcGet, calcKeys, calcPost, calcPut, errorText, type ImportRow, type SalaryRow } from './api';
import { fileToBase64, IMPORT_STATUS_WORDS, rupees } from './helpers';

function SalaryDialog({ row, onClose }: { row: SalaryRow; onClose(): void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const [gross, setGross] = useState(row.monthlyGross === null ? '' : String(row.monthlyGross));
  const [pf, setPf] = useState(row.pfApplicable ?? true);
  const [esi, setEsi] = useState(row.esiApplicable ?? true);
  const [pwd, setPwd] = useState(row.pwd ?? false);
  const [esiContinue, setEsiContinue] = useState(row.esiContinue ?? false);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const n = Number(gross);
      if (gross.trim() === '' || !Number.isFinite(n) || n < 0) throw new Error('Monthly CTC must be an amount of 0 or more');
      return calcPut(`/salary/${row.employeeId}`, { monthlyGross: n, pfApplicable: pf, esiApplicable: esi, pwd, esiContinue });
    },
    onSuccess: () => { void client.invalidateQueries({ queryKey: calcKeys.salary }); toast({ title: 'Salary saved', description: row.employeeName }); onClose(); },
    onError: e => setError(errorText(e)),
  });

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{row.employeeName}</DialogTitle>
          <DialogDescription>{row.employeeCode}. This corrects the salary in force now (a typing mistake). For a raise, tick the person and use Add increment, which keeps the old salary for earlier months.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); save.mutate(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="s-gross">Monthly CTC (₹)</Label>
            <Input id="s-gross" inputMode="decimal" value={gross} onChange={e => setGross(e.target.value)} autoFocus />
          </div>
          <div className="flex flex-wrap gap-6">
            <div className="flex items-center gap-3"><Switch id="s-pf" checked={pf} onCheckedChange={setPf} /><Label htmlFor="s-pf">In EPFO (PF applies)</Label></div>
            <div className="flex items-center gap-3"><Switch id="s-esi" checked={esi} onCheckedChange={setEsi} /><Label htmlFor="s-esi">ESI may apply</Label></div>
            <div className="flex items-center gap-3"><Switch id="s-pwd" checked={pwd} onCheckedChange={setPwd} /><Label htmlFor="s-pwd">Person with a disability</Label></div>
            <div className="flex items-center gap-3"><Switch id="s-esicont" checked={esiContinue} onCheckedChange={setEsiContinue} /><Label htmlFor="s-esicont">ESI continuing from before</Label></div>
          </div>
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface Preview { file: string; sheet: string; rows: ImportRow[]; ready: number }

function ImportDialog({ onClose }: { onClose(): void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = useMutation({
    mutationFn: async (chosen: File) => {
      const encoded = await fileToBase64(chosen);
      const result = await calcPost<{ sheet: string; rows: ImportRow[]; ready: number }>('/salary/import/preview', { file: encoded });
      return { file: encoded, ...result };
    },
    onSuccess: result => { setFile(result.file); setPreview(result); setError(null); },
    onError: e => { setPreview(null); setError(errorText(e)); },
  });
  const commit = useMutation({
    mutationFn: () => calcPost<{ saved: number; skipped: number }>('/salary/import/commit', { file }),
    onSuccess: r => {
      void client.invalidateQueries({ queryKey: calcKeys.salary });
      toast({ title: `${r.saved} salaries saved`, description: r.skipped ? `${r.skipped} rows were left out` : undefined });
      onClose();
    },
    onError: e => setError(errorText(e)),
  });

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import salaries from Excel</DialogTitle>
          <DialogDescription>
            Choose a payroll sheet with the columns Employee ID, Monthly Gross, PF Applicable (Y/N) and ESI Applicable (Y/N). People are matched by Employee ID. You see the result before anything is saved.
            Names and bank details in the file are ignored.
          </DialogDescription>
        </DialogHeader>
        <input ref={input} type="file" accept=".xlsx,.xls" className="hidden" data-testid="salary-file"
          onChange={e => { const f = e.target.files?.[0]; if (f) read.mutate(f); e.target.value = ''; }} />
        <Button type="button" variant="outline" onClick={() => input.current?.click()} disabled={read.isPending}>
          <FileUp className="mr-2 h-4 w-4" />{read.isPending ? 'Reading…' : preview ? 'Choose a different file' : 'Choose an Excel file'}
        </Button>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        {preview && (
          <div className="space-y-3">
            <p className="text-sm"><span className="font-medium">{preview.ready}</span> of {preview.rows.length} rows are ready to save{preview.ready < preview.rows.length ? '. The others are left out until fixed.' : '.'}</p>
            <div className="max-h-[40dvh] overflow-y-auto rounded-md border">
              <Table>
                <TableHeader><TableRow><TableHead>Row</TableHead><TableHead>Code</TableHead><TableHead>Employee</TableHead><TableHead className="text-right">Gross</TableHead><TableHead>PF / ESI</TableHead><TableHead>Result</TableHead></TableRow></TableHeader>
                <TableBody>
                  {preview.rows.map(r => (
                    <TableRow key={r.row}>
                      <TableCell>{r.row}</TableCell><TableCell>{r.code}</TableCell><TableCell>{r.employeeName ?? '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.monthlyGross === null ? '—' : rupees(r.monthlyGross)}</TableCell>
                      <TableCell>{r.pf === null ? '?' : r.pf ? 'Y' : 'N'} / {r.esi === null ? '?' : r.esi ? 'Y' : 'N'}</TableCell>
                      <TableCell><Badge variant={r.status === 'READY' ? 'default' : 'destructive'} title={r.problem ?? undefined}>{IMPORT_STATUS_WORDS[r.status]}</Badge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={() => commit.mutate()} disabled={!preview || preview.ready === 0 || commit.isPending}>
            {commit.isPending ? 'Saving…' : `Save ${preview?.ready ?? 0} salaries`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SalaryTab({ role }: { role: 'DIRECTOR' | 'ADMIN' }) {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<SalaryRow | null>(null);
  const [importing, setImporting] = useState(false);
  const [picked, setPicked] = useState<Map<number, SalaryRow>>(new Map());
  const [incrementing, setIncrementing] = useState(false);
  const client = useQueryClient();
  const toggle = (r: SalaryRow, on: boolean) => setPicked(prev => { const next = new Map(prev); if (on) next.set(r.employeeId, r); else next.delete(r.employeeId); return next; });
  const rows = useQuery({ queryKey: calcKeys.salary, queryFn: async () => (await calcGet<{ rows: SalaryRow[] }>('/salary')).rows, retry: false });
  const isDirector = role === 'DIRECTOR';

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (rows.data ?? []).filter(r => !needle || r.employeeName.toLowerCase().includes(needle) || r.employeeCode.toLowerCase().includes(needle));
  }, [rows.data, search]);
  const missing = (rows.data ?? []).filter(r => r.status === 'ACTIVE' && r.monthlyGross === null).length;

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="text-lg">Salary set-up</CardTitle>
          <CardDescription>Each person&apos;s monthly CTC (the gross is worked out from it), and whether PF and ESI apply. Everyone with a salary here is paid when payroll is generated.</CardDescription>
        </div>
        {isDirector && (
          <div className="flex flex-wrap justify-end gap-2">
            {picked.size > 0 && (
              <>
                <Button variant="ghost" onClick={() => setPicked(new Map())}>Clear ({picked.size})</Button>
                <Button variant="secondary" onClick={() => setIncrementing(true)} data-testid="add-increments"><TrendingUp className="mr-2 h-4 w-4" />Add increment ({picked.size})</Button>
              </>
            )}
            <Button onClick={() => setImporting(true)}><FileUp className="mr-2 h-4 w-4" />Import from Excel</Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {missing > 0 && <Alert><AlertDescription>{missing} active {missing === 1 ? 'person has' : 'people have'} no salary yet and will be left out of the payroll.</AlertDescription></Alert>}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name or code" aria-label="Search salaries" />
        </div>
        {rows.isLoading ? <Skeleton className="h-48 w-full" /> : rows.isError ? <Alert variant="destructive"><AlertDescription>{errorText(rows.error)}</AlertDescription></Alert> : shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{search ? 'Nobody matches your search.' : 'There are no employees yet.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>{isDirector && <TableHead className="w-10"><span className="sr-only">Choose</span></TableHead>}<TableHead>Employee</TableHead><TableHead className="text-right">Monthly CTC</TableHead><TableHead>PF</TableHead><TableHead>ESI</TableHead>{isDirector && <TableHead className="w-12" />}</TableRow></TableHeader>
              <TableBody>
                {shown.map(r => (
                  <TableRow key={r.employeeId}>
                    {isDirector && <TableCell><Checkbox checked={picked.has(r.employeeId)} disabled={r.monthlyGross === null} onCheckedChange={v => toggle(r, v === true)} aria-label={`Choose ${r.employeeName} for an increment`} /></TableCell>}
                    <TableCell><div className="font-medium">{r.employeeName}{r.status !== 'ACTIVE' && <Badge variant="secondary" className="ml-2">Inactive</Badge>}{r.lastWorkingDay && <Badge variant="outline" className="ml-2" title="Paid up to this day, then left off the payroll">Stops paying after {r.lastWorkingDay}</Badge>}</div><div className="text-xs text-muted-foreground">{r.employeeCode}{r.branch ? ` · ${r.branch}` : ''}</div></TableCell>
                    <TableCell className="text-right tabular-nums">{r.monthlyGross === null ? <Badge variant="destructive">Not set</Badge> : rupees(r.monthlyGross)}</TableCell>
                    <TableCell>{r.pfApplicable === null ? '—' : r.pfApplicable ? 'Yes' : 'No'}</TableCell>
                    <TableCell>{r.esiApplicable === null ? '—' : r.esiApplicable ? 'Yes' : 'No'}</TableCell>
                    {isDirector && <TableCell><Button variant="ghost" size="icon" aria-label={`Edit salary of ${r.employeeName}`} onClick={() => setEditing(r)}><Pencil className="h-4 w-4" /></Button></TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      {editing && <SalaryDialog key={editing.employeeId} row={editing} onClose={() => setEditing(null)} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {incrementing && picked.size > 0 && (
        <IncrementDialog people={[...picked.values()].map(r => ({ employeeId: r.employeeId, name: r.employeeName }))} onClose={() => setIncrementing(false)}
          onDone={() => { setIncrementing(false); setPicked(new Map()); void client.invalidateQueries({ queryKey: calcKeys.salary }); void client.invalidateQueries({ queryKey: ['payroll-calc'] }); }} />
      )}
    </Card>
  );
}
