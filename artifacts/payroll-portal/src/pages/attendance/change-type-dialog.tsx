import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { adminGet, adminPost } from './api';
import { requestKeys, type LeaveRequest, type TypeOption } from './leave-requests-api';
import { requestDates } from './request-helpers';
import { errorText, useRefresh } from './use-attendance';

export const optionText = (o: Pick<TypeOption, 'name' | 'tracksBalance' | 'balance'>): string =>
  o.tracksBalance ? `${o.name} (available: ${o.balance} ${o.balance === 1 ? 'day' : 'days'})` : `${o.name} (without pay)`;

/** What is paid now, against what it would be. A pending request has used nothing yet, so it shows its estimate. */
export function ChangeSummary({ request, option }: { request: LeaveRequest; option: TypeOption }) {
  const now = request.status === 'PENDING' && request.ifApproved?.ok ? request.ifApproved : request;
  return (
    <table className="w-full text-sm" data-testid="change-summary">
      <thead><tr className="text-left text-muted-foreground"><th className="py-1 font-medium" /><th className="font-medium">Now</th><th className="font-medium">After</th></tr></thead>
      <tbody>
        <tr className="border-t"><td className="py-1">Leave type</td><td>{request.leaveTypeName}</td><td className="font-semibold">{option.name}</td></tr>
        <tr className="border-t"><td className="py-1">Paid days</td><td>{now.paidDays}</td><td className="font-semibold">{option.paidDays}</td></tr>
        <tr className="border-t"><td className="py-1">Days without pay</td><td>{now.lopDays}</td><td className="font-semibold">{option.lopDays}</td></tr>
        {option.tracksBalance && (
          <tr className="border-t"><td className="py-1">{`${option.name} balance`}</td><td>{option.balance}</td>
            <td className="font-semibold">{request.status === 'APPROVED' ? option.balanceAfter : `${option.balanceAfter} if approved`}</td></tr>
        )}
      </tbody>
    </table>
  );
}

export function ChangeTypeDialog({ request, onClose }: { request: LeaveRequest; onClose(): void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [typeId, setTypeId] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const options = useQuery({
    queryKey: [...requestKeys.all, 'type-options', request.id], staleTime: 0, retry: false,
    queryFn: () => adminGet<{ options: TypeOption[] }>(`/leave/requests/${request.id}/type-options`),
  });
  const chosen = options.data?.options.find(o => o.typeId === typeId) ?? null;
  const run = useMutation({
    mutationFn: () => adminPost<{ toName: string; paidDays: number; lopDays: number }>(`/leave/requests/${request.id}/change-type`, { leaveTypeId: typeId, reason }),
    onSuccess: r => {
      refresh(requestKeys.all);
      toast({ title: 'Leave type changed', description: `${request.employeeName}: ${r.toName}, ${r.paidDays} paid, ${r.lopDays} without pay` });
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent data-testid="change-type-dialog">
        <DialogHeader>
          <DialogTitle>Change leave type</DialogTitle>
          <DialogDescription>{`${request.employeeName} · ${request.leaveTypeName} · ${requestDates(request)}`}</DialogDescription>
        </DialogHeader>
        {options.isLoading ? <Skeleton className="h-24 w-full" />
          : options.isError ? <Alert variant="destructive" role="alert"><AlertDescription>{errorText(options.error)}</AlertDescription></Alert>
          : (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>New leave type</Label>
                <Select value={typeId === null ? undefined : String(typeId)} onValueChange={v => setTypeId(Number(v))}>
                  <SelectTrigger aria-label="New leave type"><SelectValue placeholder="Choose a leave type" /></SelectTrigger>
                  <SelectContent>{options.data!.options.map(o => <SelectItem key={o.typeId} value={String(o.typeId)} disabled={o.why !== null}>{optionText(o)}</SelectItem>)}</SelectContent>
                </Select>
                {options.data!.options.filter(o => o.why).map(o => <p key={o.typeId} className="text-xs text-muted-foreground">{o.why}</p>)}
              </div>
              {chosen && <ChangeSummary request={request} option={chosen} />}
              <div className="space-y-1">
                <Label htmlFor="change-reason">Reason for the change</Label>
                <Input id="change-reason" maxLength={500} placeholder="For example: chosen wrongly by mistake" value={reason} onChange={e => setReason(e.target.value)} />
              </div>
              <p className="text-xs text-muted-foreground">The dates stay the same, and the employee is told on WhatsApp. If you have already made that month&apos;s payroll sheet, generate it again.</p>
            </div>
          )}
        {run.isError && <Alert variant="destructive" role="alert"><AlertDescription>{errorText(run.error)}</AlertDescription></Alert>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Keep as it is</Button>
          <Button type="button" disabled={!chosen || reason.trim() === '' || run.isPending} onClick={() => run.mutate()}>
            {run.isPending ? 'Saving…' : chosen ? `Change to ${chosen.name}` : 'Change leave type'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
