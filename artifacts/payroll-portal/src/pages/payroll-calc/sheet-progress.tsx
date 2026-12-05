import * as React from 'react';
import { cn } from '@/lib/utils';
import { PAYROLL_STEPS } from '../home/home-helpers';
import type { DraftView } from './api';
import { rupees } from './helpers';

/** How many steps are done: sheet made = 2, finalised = 5. The next one is the one to do. */
export const stepsDone = (status: string): number => (status === 'FINALISED' ? 5 : 2);

/** The month's steps in order, and a totals strip that stays at the top while the long sheet scrolls. */
export function SheetProgress({ view }: { view: DraftView }) {
  const done = stepsDone(view.draft.status);
  const t = view.totals;
  const problems = view.lines.filter(l => l.warnings.length > 0).length;
  return (
    <div className="space-y-3" data-testid="sheet-progress">
      <ol className="flex" aria-label="Steps for this month">
        {PAYROLL_STEPS.map((s, i) => (
          <li key={s.key} className={cn('relative flex-1 text-center text-xs text-muted-foreground', i < done && 'text-foreground', i === done && 'font-semibold text-foreground')} aria-current={i === done ? 'step' : undefined}>
            <span className={cn('relative z-10 mx-auto mb-1.5 block h-3.5 w-3.5 rounded-full border-2 bg-card', i < done && 'border-emerald-500 bg-emerald-500', i === done && 'border-primary bg-primary/20')} />
            {i < PAYROLL_STEPS.length - 1 && <span className={cn('absolute left-1/2 top-[6px] h-0.5 w-full bg-border', i < done && 'bg-emerald-500')} />}
            {s.label}
          </li>
        ))}
      </ol>
      <div className="sticky top-16 z-20 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border bg-card/95 px-4 py-2 text-sm shadow-sm backdrop-blur" data-testid="totals-strip">
        <span className="text-muted-foreground">{view.draft.status === 'FINALISED' ? 'Finalised' : 'Draft'}</span>
        <span>People <b className="ml-1 tabular-nums">{t.people}</b></span>
        <span>Net pay <b className="ml-1 tabular-nums">₹{rupees(t.net)}</b></span>
        {(t.extras ?? 0) > 0 && <span>Extra earnings <b className="ml-1 tabular-nums">₹{rupees(t.extras ?? 0)}</b></span>}
        <span>Total to pay <b className="ml-1 tabular-nums">₹{rupees(t.payable ?? t.net)}</b></span>
        {problems > 0 && <span className="rounded-full border border-amber-500/50 px-2 py-0.5 text-xs text-amber-500">{problems} {problems === 1 ? 'line has' : 'lines have'} a warning</span>}
      </div>
    </div>
  );
}
