import { ShieldAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CalcApiError, errorText, useCalcMe } from './api';
import { BankTab } from './bank-tab';
import { RulesTab } from './rules-tab';
import { SalaryTab } from './salary-tab';
import { SheetTab } from './sheet-tab';

/** Payroll calculator: generate a month's payroll as a draft sheet, correct it, and set the salaries and rules it uses. */
export default function PayrollCalcPage() {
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
      <div>
        <h1 className="text-2xl font-semibold">Payroll calculator</h1>
        <p className="text-sm text-muted-foreground">Works out each person&apos;s pay from leave, lates and the rules. A draft is only a draft: nothing is paid until you say so.</p>
      </div>
      <Tabs defaultValue="sheet">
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
