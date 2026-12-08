import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PageHeader } from '@/components/page-header';
import { accessRequest, NO_ACCESS, STAFF_MODULES, type StaffAccess } from '@/lib/access';

export interface StaffLogin {
  id: number; name: string; email: string; isActive: boolean; mustChangePassword: boolean; access: StaffAccess; lastLoginAt: string | null;
}
const usersKey = ['users'] as const;

export function AccessChoices({ value, onChange }: { value: StaffAccess; onChange(next: StaffAccess): void }) {
  return (
    <Table data-testid="access-choices">
      <TableHeader><TableRow><TableHead>Module</TableHead><TableHead className="w-24 text-center">No access</TableHead><TableHead className="w-16 text-center">View</TableHead></TableRow></TableHeader>
      <TableBody>
        {STAFF_MODULES.map(m => (
          <TableRow key={m.key}>
            <TableCell><div className="font-medium">{m.label}</div><div className="text-xs text-muted-foreground">{m.help}</div></TableCell>
            {(['NONE', 'VIEW'] as const).map(level => (
              <TableCell key={level} className="text-center">
                <input type="radio" name={`access-${m.key}`} aria-label={`${m.label}: ${level === 'NONE' ? 'No access' : 'View'}`} checked={value[m.key] === level} onChange={() => onChange({ ...value, [m.key]: level })} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function LoginsTable({ users, onAccess, onReset, onActive }: {
  users: StaffLogin[]; onAccess(u: StaffLogin): void; onReset(u: StaffLogin): void; onActive(u: StaffLogin): void;
}) {
  if (users.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">No staff logins yet.</p>;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Email</TableHead><TableHead>Status</TableHead><TableHead>Last sign-in</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {users.map(u => (
            <TableRow key={u.id}>
              <TableCell className="font-medium">{u.name}</TableCell>
              <TableCell>{u.email}</TableCell>
              <TableCell>
                {!u.isActive ? <Badge variant="destructive">Revoked</Badge> : u.mustChangePassword ? <Badge variant="warning">Temporary password</Badge> : <Badge variant="success">Active</Badge>}
              </TableCell>
              <TableCell>{u.lastLoginAt ?? 'Never'}</TableCell>
              <TableCell>
                <div className="flex justify-end gap-2 whitespace-nowrap">
                  <Button size="sm" variant="outline" onClick={() => onAccess(u)}>Access</Button>
                  <Button size="sm" variant="outline" onClick={() => onReset(u)}>Reset password</Button>
                  <Button size="sm" variant={u.isActive ? 'destructive' : 'outline'} onClick={() => onActive(u)}>{u.isActive ? 'Revoke' : 'Restore'}</Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

type Open = { mode: 'add' } | { mode: 'access' | 'reset' | 'active'; user: StaffLogin } | null;

export default function UsersPage() {
  const client = useQueryClient();
  const list = useQuery({ queryKey: usersKey, retry: false, queryFn: async () => (await accessRequest<{ users: StaffLogin[] }>('/users')).users });
  const [open, setOpen] = useState<Open>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [access, setAccess] = useState<StaffAccess>(NO_ACCESS);
  const [issued, setIssued] = useState<{ email: string; password: string } | null>(null);

  const close = () => { setOpen(null); act.reset(); };
  const act = useMutation({
    mutationFn: async (): Promise<{ email: string; password: string } | null> => {
      if (!open) return null;
      if (open.mode === 'add') {
        const r = await accessRequest<{ temporaryPassword: string }>('/users', 'POST', { name, email, access });
        return { email: email.trim().toLowerCase(), password: r.temporaryPassword };
      }
      if (open.mode === 'access') { await accessRequest(`/users/${open.user.id}/access`, 'PATCH', { access }); return null; }
      if (open.mode === 'reset') {
        const r = await accessRequest<{ temporaryPassword: string }>(`/users/${open.user.id}/reset-password`, 'POST', {});
        return { email: open.user.email, password: r.temporaryPassword };
      }
      await accessRequest(`/users/${open.user.id}/active`, 'POST', { active: !open.user.isActive });
      return null;
    },
    onSuccess: result => { setIssued(result); setOpen(null); void client.invalidateQueries({ queryKey: usersKey }); },
  });

  const title = !open ? '' : open.mode === 'add' ? 'Add login' : open.mode === 'access' ? `Access for ${open.user.name}`
    : open.mode === 'reset' ? `Reset the password of ${open.user.name}?` : `${open.user.isActive ? 'Revoke' : 'Restore'} access for ${open.user.name}?`;

  return (
    <div className="space-y-6" data-testid="page-users">
      <PageHeader title="Users & access" subtitle="Logins for staff, limited to what you give them. Your own login is not listed and cannot be changed here."
        actions={<Button onClick={() => { setName(''); setEmail(''); setAccess(NO_ACCESS); setIssued(null); setOpen({ mode: 'add' }); }}>Add login</Button>} />
      {issued && (
        <Alert data-testid="temporary-password">
          <AlertDescription>
            Temporary password for <strong>{issued.email}</strong>: <strong className="select-all font-mono">{issued.password}</strong>. It is shown only now. Give it to them privately; they must change it at first sign-in.
            <Button variant="link" size="sm" onClick={() => setIssued(null)}>Done</Button>
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader><CardTitle className="text-base">Staff logins</CardTitle></CardHeader>
        <CardContent>
          {list.isLoading ? <Skeleton className="h-24 w-full" />
            : list.isError ? <Alert variant="destructive"><AlertDescription>{list.error.message}</AlertDescription></Alert>
              : <LoginsTable users={list.data ?? []}
                  onAccess={user => { setAccess(user.access); setOpen({ mode: 'access', user }); }}
                  onReset={user => { setIssued(null); setOpen({ mode: 'reset', user }); }}
                  onActive={user => setOpen({ mode: 'active', user })} />}
        </CardContent>
      </Card>
      {open && (
        <Dialog open onOpenChange={o => { if (!o) close(); }}>
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {open.mode === 'reset' ? 'A new temporary password is made and they are signed out.'
                  : open.mode === 'active' ? (open.user.isActive ? 'They are signed out at their next click and cannot sign in again.' : 'They can sign in again with their password.')
                    : 'Everything not ticked is blocked. Payroll, payslips, employees and settings are never open to staff logins.'}
              </DialogDescription>
            </DialogHeader>
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); act.mutate(); }}>
              {open.mode === 'add' && (
                <>
                  <div className="space-y-1"><Label htmlFor="user-name">Name</Label><Input id="user-name" required maxLength={100} value={name} onChange={e => setName(e.target.value)} /></div>
                  <div className="space-y-1"><Label htmlFor="user-email">Email (used to sign in)</Label><Input id="user-email" type="email" required maxLength={200} autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} /></div>
                </>
              )}
              {(open.mode === 'add' || open.mode === 'access') && <AccessChoices value={access} onChange={setAccess} />}
              {act.isError && <Alert variant="destructive" role="alert"><AlertDescription>{act.error.message}</AlertDescription></Alert>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>Cancel</Button>
                <Button type="submit" disabled={act.isPending}>{act.isPending ? 'Saving…' : 'Confirm'}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
