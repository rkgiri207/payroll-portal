import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { calcGet, calcKeys, calcPut, errorText, type CalcSettings } from './api';
import { fromForm, LABELS, toForm } from './helpers';

const GROUPS: { title: string; hint?: string; keys: (keyof CalcSettings)[] }[] = [
  { title: 'Salary split', hint: 'How the gross is divided (the gross is worked out from the monthly CTC). The four must add up to 100%.', keys: ['basicPct', 'daPct', 'hraPct', 'otherPct'] },
  { title: 'Days', hint: 'For someone who joined or left in the month, pay is cut by days payable ÷ standard days. Absence is cut by days present ÷ working days.', keys: ['standardDays'] },
  { title: 'Provident fund (PF)', hint: 'On the statutory wages (Basic + DA, plus any HRA and other above half of the pay), up to the wage ceiling.', keys: ['pfEmployeeRate', 'pfEmployerRate', 'pfCap'] },
  { title: 'ESI', hint: 'On the same statutory wages, rounded up to the next rupee. It applies only while the full-month wages are within the ceiling (or the person is continuing).', keys: ['esiEmployeeRate', 'esiEmployerRate', 'esiCeiling', 'esiCeilingPwd', 'esiExemptDailyWage'] },
  { title: 'Professional tax (PT)', hint: 'Looked up on the pay actually earned, after absence.', keys: ['ptSlab1Upper', 'ptSlab2Upper', 'ptSlab2Amount', 'ptAboveAmount'] },
  { title: 'Lates', hint: 'Valid late check-ins in the month. Every this-many lates cost the days below. Set the first to 0 to switch the late rule off.', keys: ['latesPerDeduction', 'lateDeductionDays'] },
];

export function RulesTab({ role }: { role: 'DIRECTOR' | 'ADMIN' }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const settings = useQuery({ queryKey: calcKeys.settings, queryFn: async () => (await calcGet<{ settings: CalcSettings }>('/settings')).settings, retry: false });
  const [form, setForm] = useState<Record<keyof CalcSettings, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canEdit = role === 'DIRECTOR';

  useEffect(() => { if (settings.data) setForm(toForm(settings.data)); }, [settings.data]);

  const save = useMutation({
    mutationFn: () => {
      const parsed = fromForm(form!);
      if (!parsed.ok) throw new Error(parsed.error);
      return calcPut<{ settings: CalcSettings }>('/settings', parsed.value);
    },
    onSuccess: r => { client.setQueryData(calcKeys.settings, r.settings); toast({ title: 'Rules saved', description: 'They apply to the next payroll you generate. Sheets already made keep the rules they used.' }); },
    onError: e => setError(errorText(e)),
  });

  if (settings.isLoading || !form) return settings.isError ? <Alert variant="destructive"><AlertDescription>{errorText(settings.error)}</AlertDescription></Alert> : <Skeleton className="h-64 w-full" />;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Payroll rules</CardTitle>
        <CardDescription>The same values as the Settings sheet of your payroll workbook. Percentages are typed as 12 for 12%.{canEdit ? '' : ' Only the Director can change them.'}</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-6" onSubmit={e => { e.preventDefault(); setError(null); save.mutate(); }}>
          {GROUPS.map(g => (
            <fieldset key={g.title} className="space-y-3 border-t pt-4 first:border-t-0 first:pt-0">
              <legend className="text-sm font-semibold">{g.title}</legend>
              {g.hint && <p className="text-xs text-muted-foreground">{g.hint}</p>}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {g.keys.map(k => (
                  <div key={k} className="space-y-1.5">
                    <Label htmlFor={`r-${k}`}>{LABELS[k]}</Label>
                    <Input id={`r-${k}`} inputMode="decimal" value={form[k]} disabled={!canEdit} onChange={e => setForm(f => f && { ...f, [k]: e.target.value })} />
                  </div>
                ))}
              </div>
            </fieldset>
          ))}
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          {canEdit && <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save rules'}</Button>}
        </form>
      </CardContent>
    </Card>
  );
}
