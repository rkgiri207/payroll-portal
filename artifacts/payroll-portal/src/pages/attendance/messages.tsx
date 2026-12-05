import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, MessageSquare, RefreshCw } from 'lucide-react';
import { downloadCsv, toCsv } from '@/lib/csv';
import { markFailuresSeen } from '@/lib/seen';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { adminGet, todayIst } from './api';
import { formatDay, formatTime } from './dashboard-helpers';
import { AccessMessage } from './setup';
import { useMe } from './use-attendance';

export type ReplyState = 'REPLIED' | 'PENDING' | 'FAILED' | 'NO_REPLY' | 'NOT_NEEDED' | 'ERROR';
export interface LoggedReply { id: string; kind: string; status: string; text: string | null; lastError: string | null; attempts: number; createdAt: string; sentAt: string | null; deliveredAt: string | null }
export interface LoggedMessage {
  id: string; receivedAt: string; employeeId: number | null; employeeName: string | null; fromMasked: string | null;
  command: string | null; outcome: string; detail: string | null; state: ReplyState; replies: LoggedReply[];
}
interface MessageList { rows: LoggedMessage[]; limited: boolean }

const STATE: Record<ReplyState, { label: string; tone: string }> = {
  REPLIED: { label: 'Reply sent', tone: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
  PENDING: { label: 'Reply on its way', tone: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300' },
  FAILED: { label: 'Reply failed', tone: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300' },
  NO_REPLY: { label: 'No reply', tone: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300' },
  ERROR: { label: 'Error, no reply', tone: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300' },
  NOT_NEEDED: { label: 'No reply needed', tone: 'border-border bg-muted/40 text-muted-foreground' },
};

const OUTCOME_TEXT: Record<string, string> = {
  IGNORED_UNREGISTERED: 'Number not registered',
  IGNORED_GROUP: 'Group message',
  IGNORED_NOT_COMMAND: 'Not one of the commands',
  IGNORED_NOT_TEXT: 'Not a text message',
};

const DELIVERY_TEXT: Record<string, string> = {
  QUEUED: 'Waiting to send', SENDING: 'Sending', SENT: 'Sent', DELIVERED: 'Delivered', READ: 'Read', FAILED: 'Failed', STUBBED: 'Test mode (not sent)', CANCELLED: 'Cancelled',
};

/** The table, given its rows. */
export function MessageTable({ rows }: { rows: LoggedMessage[] }) {
  if (rows.length === 0) return <p className="p-6 text-center text-sm text-muted-foreground" data-testid="no-messages">No messages for these choices.</p>;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow><TableHead>When</TableHead><TableHead>From</TableHead><TableHead>They sent</TableHead><TableHead>Our reply</TableHead><TableHead>Result</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(m => (
            <TableRow key={m.id} data-testid="message-row">
              <TableCell className="whitespace-nowrap"><div>{formatTime(m.receivedAt)}</div><div className="text-xs text-muted-foreground">{formatDay(m.receivedAt)}</div></TableCell>
              <TableCell>
                <div className="font-medium">{m.employeeName ?? 'Unknown number'}</div>
                {m.fromMasked && <div className="text-xs text-muted-foreground">{m.fromMasked}</div>}
              </TableCell>
              <TableCell>
                {m.command ? <Badge variant="secondary">{m.command}</Badge> : <span className="text-sm text-muted-foreground">{OUTCOME_TEXT[m.outcome] ?? 'Not a command'}</span>}
                {m.detail && <div className="mt-1 max-w-xs text-xs text-muted-foreground">{m.detail}</div>}
              </TableCell>
              <TableCell className="max-w-md">
                {m.replies.length === 0 && <span className="text-sm text-muted-foreground">—</span>}
                {m.replies.map(r => (
                  <div key={r.id} className="mb-2 last:mb-0">
                    <div className="text-sm">{r.text ?? (r.kind === 'LINK' ? 'A one-time link was sent' : 'A message was sent')}</div>
                    <div className="text-xs text-muted-foreground">
                      {DELIVERY_TEXT[r.status] ?? r.status}
                      {r.deliveredAt ? `, delivered ${formatTime(r.deliveredAt)}` : r.sentAt ? `, sent ${formatTime(r.sentAt)}` : ''}
                      {r.attempts > 1 ? `, tried ${r.attempts} times` : ''}
                    </div>
                    {r.lastError && <div className="text-xs text-red-600 dark:text-red-400">{r.lastError}</div>}
                  </div>
                ))}
              </TableCell>
              <TableCell><span className={`inline-block rounded-md border px-2 py-0.5 text-xs font-medium ${STATE[m.state].tone}`}>{STATE[m.state].label}</span></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const COMMANDS = ['IN', 'OUT', 'HELP', 'LEAVE', 'PERMISSION', 'BALANCE'];

export default function MessagesPage() {
  const me = useMe();
  const today = todayIst();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [command, setCommand] = useState('ALL');
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [name, setName] = useState('');
  // Opening this page counts every failure so far as seen, so the number on the menu clears.
  useEffect(() => { markFailuresSeen(); }, []);

  const qs = new URLSearchParams({ from, to, ...(command !== 'ALL' ? { command } : {}), ...(problemsOnly ? { problemsOnly: 'true' } : {}) }).toString();
  const list = useQuery({ queryKey: ['attendance', 'messages', qs], enabled: me.isSuccess && from <= to, retry: false, refetchInterval: 30_000, queryFn: () => adminGet<MessageList>(`/messages?${qs}`) });

  if (me.isError) return <AccessMessage error={me.error} />;
  const needle = name.trim().toLowerCase();
  const rows = (list.data?.rows ?? []).filter(m => !needle || (m.employeeName ?? '').toLowerCase().includes(needle));
  const problems = (list.data?.rows ?? []).filter(m => ['FAILED', 'NO_REPLY', 'ERROR'].includes(m.state)).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><MessageSquare className="h-6 w-6" />WhatsApp messages</h1>
          <p className="text-sm text-muted-foreground">Every message people sent, and what we replied. The words they typed are not kept, only the command we understood.</p>
        </div>
        <div className="flex gap-2">
        <Button variant="outline" disabled={rows.length === 0} data-testid="download-messages" onClick={() => downloadCsv(`whatsapp-messages-${from}-to-${to}.csv`, toCsv(
          ['Received', 'Employee', 'They sent', 'Result', 'Our reply', 'Delivery', 'Failure reason'],
          rows.map(m => [m.receivedAt, m.employeeName ?? 'Unknown number', m.command ?? m.outcome, m.state, m.replies.map(r => r.text ?? r.kind).join(' | '), m.replies.map(r => r.status).join(' | '), m.replies.map(r => r.lastError ?? '').filter(Boolean).join(' | ')]),
        ))}><Download className="mr-2 h-4 w-4" />Download</Button>
        <Button variant="outline" onClick={() => void list.refetch()} disabled={list.isFetching}><RefreshCw className={`mr-2 h-4 w-4 ${list.isFetching ? 'animate-spin' : ''}`} />Refresh</Button>
        </div>
      </div>

      <Card>
        <CardContent className="grid gap-4 pt-6 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1.5"><Label htmlFor="msg-from">From</Label><Input id="msg-from" type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="msg-to">To</Label><Input id="msg-to" type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} /></div>
          <div className="space-y-1.5">
            <Label htmlFor="msg-command">They sent</Label>
            <Select value={command} onValueChange={setCommand}>
              <SelectTrigger id="msg-command"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="ALL">Any command</SelectItem>{COMMANDS.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5"><Label htmlFor="msg-name">Employee name</Label><Input id="msg-name" value={name} onChange={e => setName(e.target.value)} placeholder="type to search" /></div>
          <div className="flex items-end gap-3 pb-2"><Switch id="msg-problems" checked={problemsOnly} onCheckedChange={setProblemsOnly} /><Label htmlFor="msg-problems">Only problems</Label></div>
        </CardContent>
      </Card>

      {list.isError && <Alert variant="destructive" role="alert"><AlertDescription>{list.error instanceof Error ? list.error.message : 'Could not load the messages'}</AlertDescription></Alert>}
      {list.isLoading && <Skeleton className="h-64 w-full" />}
      {list.data && (
        <Card>
          <CardContent className="p-0">
            <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3 text-sm">
              <span>{rows.length} {rows.length === 1 ? 'message' : 'messages'}</span>
              {problems > 0 && <Badge variant="destructive">{problems} with a problem</Badge>}
              {list.data.limited && <span className="text-muted-foreground">Showing the latest ones only. Narrow the dates to see the rest.</span>}
            </div>
            <MessageTable rows={rows} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
