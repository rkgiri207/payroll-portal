import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { accessKey, accessRequest } from '@/lib/access';

/** Shown instead of every page until the temporary password is replaced. */
export default function ChangePassword() {
  const client = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const save = useMutation({
    mutationFn: () => accessRequest('/auth/change-password', 'POST', { currentPassword: current, newPassword: next }),
    onSuccess: () => client.invalidateQueries({ queryKey: accessKey }),
  });
  const mismatch = again !== '' && next !== again;
  const field = (id: string, label: string, value: string, set: (v: string) => void, autoComplete: string) => (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="password" required autoComplete={autoComplete} value={value} onChange={e => set(e.target.value)} />
    </div>
  );
  return (
    <Card className="mx-auto max-w-md" data-testid="change-password">
      <CardHeader>
        <CardTitle>Choose your own password</CardTitle>
        <CardDescription>You signed in with a temporary password. Use at least 10 characters, with letters and numbers.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (next === again) save.mutate(); }}>
          {field('pw-current', 'Temporary password', current, setCurrent, 'current-password')}
          {field('pw-new', 'New password', next, setNext, 'new-password')}
          {field('pw-again', 'New password again', again, setAgain, 'new-password')}
          {mismatch && <p className="text-sm text-destructive">The two new passwords are different.</p>}
          {save.isError && <Alert variant="destructive" role="alert"><AlertDescription>{save.error.message}</AlertDescription></Alert>}
          <Button type="submit" disabled={!current || !next || next !== again || save.isPending}>{save.isPending ? 'Saving…' : 'Save password'}</Button>
        </form>
      </CardContent>
    </Card>
  );
}
