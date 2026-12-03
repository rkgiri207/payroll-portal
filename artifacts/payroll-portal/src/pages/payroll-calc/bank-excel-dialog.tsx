import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { bankKeys, calcPost, errorText, type BankExcelPreview, type BankExcelRow } from './api';
import { BANK_EXCEL_WORDS, excelSaveCount, fileToBase64, maskedAccount } from './helpers';

/** The preview of a bank sheet: what is ready, what needs a look, and what cannot be saved. Full account numbers are never shown. */
export function BankExcelTable({ rows, confirmed, onToggle }: { rows: BankExcelRow[]; confirmed: Set<number>; onToggle(row: number, on: boolean): void }) {
  return (
    <div className="max-h-[45dvh] overflow-auto rounded-md border" data-testid="bank-excel-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Row</TableHead><TableHead>Employee ID</TableHead><TableHead>Employee</TableHead><TableHead>Account</TableHead><TableHead>IFSC</TableHead><TableHead>Result</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(r => (
            <TableRow key={r.row}>
              <TableCell>{r.row}</TableCell>
              <TableCell>{r.code || '—'}</TableCell>
              <TableCell>{r.employeeName ?? '—'}{r.replaces && r.status !== 'INVALID' && <span className="block text-xs text-muted-foreground">replaces the saved details</span>}</TableCell>
              <TableCell className="tabular-nums">{maskedAccount(r.accountLast4)}</TableCell>
              <TableCell>{r.ifsc ?? '—'}</TableCell>
              <TableCell>
                <Badge variant={r.status === 'READY' ? 'default' : r.status === 'CHECK' ? 'secondary' : 'destructive'}>{BANK_EXCEL_WORDS[r.status]}</Badge>
                {r.problem && <span className="mt-1 block max-w-xs text-xs text-muted-foreground">{r.problem}</span>}
                {r.status === 'CHECK' && (
                  <span className="mt-1 flex items-center gap-2 text-xs">
                    <Checkbox id={`bx-${r.row}`} checked={confirmed.has(r.row)} onCheckedChange={v => onToggle(r.row, v === true)} aria-label={`Row ${r.row} is the right person`} />
                    <label htmlFor={`bx-${r.row}`}>This is the right person</label>
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function BankExcelDialog({ onClose }: { onClose(): void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<string | null>(null);
  const [preview, setPreview] = useState<BankExcelPreview | null>(null);
  const [confirmed, setConfirmed] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const read = useMutation({
    mutationFn: async (chosen: File) => {
      const encoded = await fileToBase64(chosen);
      return { encoded, result: await calcPost<BankExcelPreview>('/bank/excel/preview', { file: encoded }) };
    },
    onSuccess: ({ encoded, result }) => { setFile(encoded); setPreview(result); setConfirmed(new Set()); setError(null); },
    onError: e => { setPreview(null); setError(errorText(e)); },
  });
  const commit = useMutation({
    mutationFn: () => calcPost<{ saved: number; skipped: number }>('/bank/excel/commit', { file, confirmRows: [...confirmed] }),
    onSuccess: r => {
      void client.invalidateQueries({ queryKey: bankKeys.bank });
      toast({ title: `${r.saved} bank accounts saved`, description: r.skipped ? `${r.skipped} rows were left out` : undefined });
      onClose();
    },
    onError: e => setError(errorText(e)),
  });
  const toSave = preview ? excelSaveCount(preview.rows, confirmed) : 0;
  const toggle = (row: number, on: boolean) => setConfirmed(prev => { const next = new Set(prev); if (on) next.add(row); else next.delete(row); return next; });

  return (
    <Dialog open onOpenChange={o => { if (!o && !commit.isPending) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import bank details from Excel</DialogTitle>
          <DialogDescription>
            Choose a sheet with a header row containing <b>Employee ID</b>, <b>Account Number</b> and <b>IFSC</b> columns (an Employee Name column is optional and is used to catch a wrong ID).
            Format the account number column as <b>Text</b> in Excel so long numbers are not shortened. People are matched by Employee ID, and nothing is saved until you click Save.
          </DialogDescription>
        </DialogHeader>
        <input ref={input} type="file" accept=".xlsx,.xls" className="hidden" data-testid="bank-excel-file"
          onChange={e => { const f = e.target.files?.[0]; if (f) read.mutate(f); e.target.value = ''; }} />
        <Button type="button" variant="outline" onClick={() => input.current?.click()} disabled={read.isPending}>
          <FileSpreadsheet className="mr-2 h-4 w-4" />{read.isPending ? 'Reading…' : preview ? 'Choose a different file' : 'Choose an Excel file'}
        </Button>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        {preview && (
          <div className="space-y-3">
            <p className="text-sm">
              <span className="font-medium">{preview.ready}</span> of {preview.rows.length} rows are ready
              {preview.toCheck > 0 ? `, ${preview.toCheck} need a look at the name` : ''}. The others cannot be saved until the sheet is fixed.
            </p>
            <BankExcelTable rows={preview.rows} confirmed={confirmed} onToggle={toggle} />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={() => commit.mutate()} disabled={!preview || toSave === 0 || commit.isPending} data-testid="save-bank-excel">
            {commit.isPending ? 'Saving…' : `Save ${toSave} accounts`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
