import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, FileUp, Pencil, Search } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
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
import { bankKeys, calcGet, calcPost, calcPut, errorText, type BankImportPreview, type BankRow } from './api';
import { BankExcelDialog } from './bank-excel-dialog';
import { accountProblem, bankMapping, BANK_STATUS_WORDS, duplicateChoices, fileToBase64, ifscProblem, maskedAccount } from './helpers';

const SKIP = 'skip';

function BankDialog({ row, onClose }: { row: BankRow; onClose(): void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const [account, setAccount] = useState('');
  const [ifsc, setIfsc] = useState(row.ifsc ?? '');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const problem = accountProblem(account) ?? ifscProblem(ifsc);
      if (problem) throw new Error(problem);
      return calcPut(`/bank/${row.employeeId}`, { accountNumber: account, ifsc });
    },
    onSuccess: () => { void client.invalidateQueries({ queryKey: bankKeys.bank }); toast({ title: 'Bank details saved', description: row.employeeName }); onClose(); },
    onError: e => setError(errorText(e)),
  });

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{row.employeeName}</DialogTitle>
          <DialogDescription>{row.employeeCode}. {row.accountLast4 ? `Saved account ${maskedAccount(row.accountLast4)}. Type the full number again to change it.` : 'No bank details yet.'}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); save.mutate(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="b-account">Account number</Label>
            <Input id="b-account" inputMode="numeric" autoComplete="off" value={account} onChange={e => setAccount(e.target.value)} autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="b-ifsc">IFSC code</Label>
            <Input id="b-ifsc" autoComplete="off" value={ifsc} onChange={e => setIfsc(e.target.value.toUpperCase())} placeholder="HDFC0000099" maxLength={11} />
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

function ImportDialog({ onClose }: { onClose(): void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<string | null>(null);
  const [preview, setPreview] = useState<BankImportPreview | null>(null);
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  const read = useMutation({
    mutationFn: async (chosen: File) => {
      const encoded = await fileToBase64(chosen);
      return { encoded, result: await calcPost<BankImportPreview>('/bank/import/preview', { file: encoded }) };
    },
    onSuccess: ({ encoded, result }) => {
      setFile(encoded); setPreview(result); setError(null);
      setChoices(Object.fromEntries(result.rows.map(r => [r.row, r.employeeId === null ? '' : String(r.employeeId)])));
    },
    onError: e => { setPreview(null); setError(errorText(e)); },
  });
  const commit = useMutation({
    mutationFn: () => calcPost<{ saved: number; skipped: number }>('/bank/import/commit', { file, mapping: bankMapping(choices) }),
    onSuccess: r => {
      void client.invalidateQueries({ queryKey: bankKeys.bank });
      toast({ title: `${r.saved} bank accounts saved`, description: r.skipped ? `${r.skipped} lines were left out` : undefined });
      onClose();
    },
    onError: e => setError(errorText(e)),
  });

  const chosen = Object.values(choices).filter(Boolean).length;
  const duplicates = duplicateChoices(choices);

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import bank details from a bank file</DialogTitle>
          <DialogDescription>
            Choose the salary file you uploaded to the bank before (the CBX text file). Each line is matched to an employee by name. Check every match, change any that are wrong, and
            skip the lines you do not want. Nothing is saved until you click Save. Full account numbers are never shown here.
          </DialogDescription>
        </DialogHeader>
        <input ref={input} type="file" accept=".txt,.csv,text/plain" className="hidden" data-testid="bank-file"
          onChange={e => { const f = e.target.files?.[0]; if (f) read.mutate(f); e.target.value = ''; }} />
        <Button type="button" variant="outline" onClick={() => input.current?.click()} disabled={read.isPending}>
          <FileUp className="mr-2 h-4 w-4" />{read.isPending ? 'Reading…' : preview ? 'Choose a different file' : 'Choose the bank file'}
        </Button>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        {preview && (
          <div className="space-y-3">
            <p className="text-sm"><span className="font-medium">{chosen}</span> of {preview.rows.length} lines are matched to an employee.</p>
            {duplicates.length > 0 && <Alert variant="destructive"><AlertDescription>The same employee is chosen for more than one line. Each person can have one bank account.</AlertDescription></Alert>}
            <div className="max-h-[45dvh] overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Line</TableHead><TableHead>Name in the file</TableHead><TableHead>Account</TableHead><TableHead>IFSC</TableHead><TableHead>Result</TableHead><TableHead className="min-w-56">Employee</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {preview.rows.map(r => (
                    <TableRow key={r.row}>
                      <TableCell>{r.row}</TableCell>
                      <TableCell>{r.name}</TableCell>
                      <TableCell className="tabular-nums">{maskedAccount(r.accountLast4)}</TableCell>
                      <TableCell>{r.ifsc ?? '—'}</TableCell>
                      <TableCell><Badge variant={r.status === 'MATCHED' ? 'default' : r.status === 'INVALID' ? 'destructive' : 'secondary'} title={r.problems.join('. ') || undefined}>{BANK_STATUS_WORDS[r.status]}</Badge></TableCell>
                      <TableCell>
                        {r.status === 'INVALID' ? <span className="text-xs text-muted-foreground">{r.problems[0]}</span> : (
                          <Select value={choices[r.row] || SKIP} onValueChange={v => setChoices(c => ({ ...c, [r.row]: v === SKIP ? '' : v }))}>
                            <SelectTrigger aria-label={`Employee for line ${r.row}`}><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value={SKIP}>Skip this line</SelectItem>
                              {preview.employees.map(e => <SelectItem key={e.id} value={String(e.id)}>{e.name} ({e.code}){e.hasBank ? ' — has bank details' : ''}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={() => commit.mutate()} disabled={!preview || chosen === 0 || duplicates.length > 0 || commit.isPending}>
            {commit.isPending ? 'Saving…' : `Save ${chosen} accounts`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BankTab() {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<BankRow | null>(null);
  const [importing, setImporting] = useState(false);
  const [importingExcel, setImportingExcel] = useState(false);
  const rows = useQuery({ queryKey: bankKeys.bank, queryFn: async () => (await calcGet<{ rows: BankRow[] }>('/bank')).rows, retry: false });

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (rows.data ?? []).filter(r => !needle || r.employeeName.toLowerCase().includes(needle) || r.employeeCode.toLowerCase().includes(needle));
  }, [rows.data, search]);
  const missing = (rows.data ?? []).filter(r => r.accountLast4 === null).length;

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="text-lg">Bank details</CardTitle>
          <CardDescription>Used for the salary transfer (CBX) file. Only the Director can see this tab, and only the last four digits of an account number are ever shown.</CardDescription>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => setImportingExcel(true)} data-testid="import-bank-excel"><FileSpreadsheet className="mr-2 h-4 w-4" />Import from Excel</Button>
          <Button variant="outline" onClick={() => setImporting(true)}><FileUp className="mr-2 h-4 w-4" />Import from bank file</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {missing > 0 && <Alert><AlertDescription>{missing} {missing === 1 ? 'person has' : 'people have'} no bank details yet and would be left out of the transfer file.</AlertDescription></Alert>}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name or code" aria-label="Search bank details" />
        </div>
        {rows.isLoading ? <Skeleton className="h-48 w-full" /> : rows.isError ? <Alert variant="destructive"><AlertDescription>{errorText(rows.error)}</AlertDescription></Alert> : shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{search ? 'Nobody matches your search.' : 'There are no employees yet.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Account</TableHead><TableHead>IFSC</TableHead><TableHead className="w-12" /></TableRow></TableHeader>
              <TableBody>
                {shown.map(r => (
                  <TableRow key={r.employeeId}>
                    <TableCell><div className="font-medium">{r.employeeName}</div><div className="text-xs text-muted-foreground">{r.employeeCode}</div></TableCell>
                    <TableCell className="tabular-nums">{r.accountLast4 ? maskedAccount(r.accountLast4) : <Badge variant="destructive">Not set</Badge>}</TableCell>
                    <TableCell>{r.ifsc ?? '—'}</TableCell>
                    <TableCell><Button variant="ghost" size="icon" aria-label={`Edit bank details of ${r.employeeName}`} onClick={() => setEditing(r)}><Pencil className="h-4 w-4" /></Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      {editing && <BankDialog key={editing.employeeId} row={editing} onClose={() => setEditing(null)} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {importingExcel && <BankExcelDialog onClose={() => setImportingExcel(false)} />}
    </Card>
  );
}
