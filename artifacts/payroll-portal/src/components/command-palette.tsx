import * as React from 'react';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { Search, User } from 'lucide-react';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { adminGet, type EmployeeRow } from '@/pages/attendance/api';

export interface PaletteLink { href: string; label: string; group?: string }

/** Pages whose name contains every word typed. */
export function matchPages(pages: PaletteLink[], text: string): PaletteLink[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return pages;
  return pages.filter(p => words.every(w => `${p.group ?? ''} ${p.label}`.toLowerCase().includes(w)));
}

/** Search from anywhere (Ctrl+K): jump to a page, or to a person in the Employees list. */
export function CommandPalette({ pages, canSearchPeople }: { pages: PaletteLink[]; canSearchPeople: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [debounced, setDebounced] = useState('');
  const [, go] = useLocation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(o => !o); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => { const t = setTimeout(() => setDebounced(text.trim()), 250); return () => clearTimeout(t); }, [text]);

  const people = useQuery({
    queryKey: ['palette-people', debounced], enabled: open && canSearchPeople && debounced.length >= 2, retry: false, staleTime: 30_000,
    queryFn: () => adminGet<{ employees: EmployeeRow[] }>(`/employees?limit=6&search=${encodeURIComponent(debounced)}`),
  });
  const pick = (href: string) => { setOpen(false); setText(''); go(href); };
  const shownPages = matchPages(pages, text).slice(0, 8);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="open-search" aria-label="Search people or pages"
        className="hidden h-9 min-w-[13rem] items-center gap-2 rounded-md border bg-background px-3 text-sm text-muted-foreground hover:bg-accent xl:flex">
        <Search className="h-4 w-4" />Search<kbd className="ml-auto rounded border px-1.5 text-[10px]">Ctrl K</kbd>
      </button>
      <button type="button" onClick={() => setOpen(true)} aria-label="Search" className="grid h-9 w-9 place-items-center rounded-md border text-muted-foreground hover:bg-accent xl:hidden"><Search className="h-4 w-4" /></button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="overflow-hidden p-0 sm:max-w-lg" data-testid="palette">
          <DialogTitle className="sr-only">Search</DialogTitle>
          <DialogDescription className="sr-only">Type a person or page name</DialogDescription>
          <Command shouldFilter={false}>
            <CommandInput placeholder="Search people or pages" value={text} onValueChange={setText} />
            <CommandList>
              <CommandEmpty>{debounced.length < 2 ? 'Keep typing…' : people.isFetching ? 'Searching…' : 'Nothing found.'}</CommandEmpty>
              {canSearchPeople && (people.data?.employees.length ?? 0) > 0 && (
                <CommandGroup heading="People">
                  {people.data!.employees.map(e => (
                    <CommandItem key={e.id} value={`p${e.id}`} onSelect={() => pick(`/employees?search=${encodeURIComponent(e.employeeCode)}`)}>
                      <User className="mr-2 h-4 w-4" />{e.employeeName}<span className="ml-auto text-xs text-muted-foreground">{e.employeeCode}{e.primaryCampusName ? ` · ${e.primaryCampusName}` : ''}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {shownPages.length > 0 && (
                <CommandGroup heading="Pages">
                  {shownPages.map(p => (
                    <CommandItem key={p.href} value={p.href} onSelect={() => pick(p.href)}>{p.label}{p.group && <span className="ml-auto text-xs text-muted-foreground">{p.group}</span>}</CommandItem>
                  ))}
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
