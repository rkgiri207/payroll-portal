import { ShieldAlert } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CalcApiError, errorText, useCalcMe } from './api';
import { BankTab } from './bank-tab';
import { RulesTab } from './rules-tab';
import { SalaryTab } from './salary-tab';
import { SheetTab } from './sheet-tab';

/** Payroll calculator: generate a month's payroll as a draft sheet, correct it, and set the salaries and rules it uses. */
import { useRemembered } from '@/hooks/use-remembered';

export default function PayrollCalcPage() {
  const [tab, setTab] = useRemembered('payroll-calc.tab', 'sheet', ['sheet', 'salary', 'bank', 'rules']);
  const me = useCalcMe();

  if (me.isLoading) return <Skeleton className="h-64 w-full" />;
  if (me.isError || !me.data) {
    const denied = me.error instanceof CalcApiError && me.error.status === 403;
    return denied ? (
      <Alert variant="destructive" data-testid="payroll-calc-no-access">
        <ShieldAlert className="h-4 w-4" />
        <AlertTitle>You do not have access to the payroll calculator</AlertTitle>
        <AlertDescription>Ask the Director to give your login access.</AlertDescription>
      </Alert>
    ) : <Alert variant="destructive"><AlertDescription>{errorText(me.error)}</AlertDescription></Alert>;
  }
  const role = me.data.role;

  return (
    <div className="space-y-4">
      <PageHeader title="Payroll calculator" subtitle="Works out each person&apos;s pay from leave, lates and the rules. A draft is only a draft: nothing is paid until you say so." trail={[{ label: 'Payroll' }, { label: 'Payroll calculator' }]} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="sheet">Payroll sheet</TabsTrigger>
          <TabsTrigger value="salary">Salary set-up</TabsTrigger>
          {role === 'DIRECTOR' && <TabsTrigger value="bank">Bank details</TabsTrigger>}
          <TabsTrigger value="rules">Rules</TabsTrigger>
        </TabsList>
        <TabsContent value="sheet" className="pt-4"><SheetTab role={role} /></TabsContent>
        <TabsContent value="salary" className="pt-4"><SalaryTab role={role} /></TabsContent>
        {role === 'DIRECTOR' && <TabsContent value="bank" className="pt-4"><BankTab /></TabsContent>}
        <TabsContent value="rules" className="pt-4"><RulesTab role={role} /></TabsContent>
      </Tabs>
    </div>
  );
}
