import * as React from 'react';
import type { ReactNode } from 'react';
import { Link } from 'wouter';

/** The top of every page: a small trail, the title, one line of help, and the main actions on the right. */
export function PageHeader({ title, subtitle, trail, actions }: {
  title: ReactNode; subtitle?: ReactNode; trail?: { label: string; href?: string }[]; actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3" data-testid="page-header">
      <div className="min-w-0">
        {trail && trail.length > 0 && (
          <nav aria-label="Breadcrumb" className="mb-1 text-xs text-muted-foreground">
            {trail.map((t, i) => (
              <span key={`${t.label}-${i}`}>
                {i > 0 && <span className="mx-1">&rsaquo;</span>}
                {t.href ? <Link href={t.href} className="hover:text-foreground hover:underline">{t.label}</Link> : t.label}
              </span>
            ))}
          </nav>
        )}
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
