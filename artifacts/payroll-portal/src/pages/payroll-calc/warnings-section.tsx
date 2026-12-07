import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { DraftLine } from './api';
import { daysText, rupees, shortDate } from './helpers';

const SHOWN = 5;

interface Column { head: string; cell(line: DraftLine, texts: string[]): string }
interface Group { key: string; title: string; help: string; matches(text: string): boolean; columns: Column[] }

/** The groups follow the texts the server writes; anything it does not recognise falls into "Other notes". */
const GROUPS: Group[] = [
  {
    key: 'absent', title: 'Absent days counted as loss of pay', help: 'Check the attendance for these dates. Pay is reduced for each day.',
    matches: t => /absent day/.test(t),
    columns: [
      { head: 'Absent', cell: l => `${daysText(l.absentDays)} ${l.absentDays === 1 ? 'day' : 'days'}` },
      { head: 'Dates', cell: l => l.absentDates.map(shortDate).join(', ') },
    ],
  },
  {
    key: 'setup', title: 'No campus or attendance set-up', help: 'Working days are assumed for these people. Set their campus on the Employees page, then generate again.',
    matches: t => t.startsWith('No campus'),
    columns: [{ head: 'Working days used', cell: l => String(l.workingDays) }],
  },
  {
    key: 'partial', title: 'Joined or left this month', help: 'Pay covers only part of the month. Check the days payable.',
    matches: t => /^(Joined|Left|Joined and left) this month/.test(t),
    columns: [
      { head: 'What happened', cell: (_, texts) => texts[0]!.split(' this month')[0]! },
      { head: 'Days payable', cell: l => daysText(l.daysPayable) },
    ],
  },
  {
    key: 'zero', title: 'Net pay is negative or days payable is 0', help: 'Check these before finalising. A negative net pay must be corrected first.',
    matches: t => t.startsWith('Net pay is negative') || t === 'Days payable is 0',
    columns: [
      { head: 'Days payable', cell: l => daysText(l.daysPayable) },
      { head: 'Net pay', cell: l => rupees(l.net) },
    ],
  },
];
const OTHER: Group = {
  key: 'other', title: 'Other notes', help: 'Check these lines.',
  matches: t => !GROUPS.some(g => g.matches(t)),
  columns: [{ head: 'Note', cell: (_, texts) => texts.join('. ') }],
};

function GroupBlock({ group, rows, startOpen, onOpen }: { group: Group; rows: { line: DraftLine; texts: string[] }[]; startOpen: boolean; onOpen?(line: DraftLine): void }) {
  const [all, setAll] = useState(false);
  return (
    <details open={startOpen} className="border-t py-3" data-testid={`warnings-${group.key}`}>
      <summary className="cursor-pointer text-sm font-semibold">
        {group.title}
        <span className="ml-2 rounded-full border border-amber-500/50 px-2 py-0.5 text-xs text-amber-600">{rows.length}</span>
      </summary>
      <p className="my-2 text-sm text-muted-foreground">{group.help}</p>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead><TableHead>ID</TableHead>
              {group.columns.map(c => <TableHead key={c.head}>{c.head}</TableHead>)}
              {onOpen && <TableHead className="w-20" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {(all ? rows : rows.slice(0, SHOWN)).map(({ line, texts }) => (
              <TableRow key={line.id}>
                <TableCell>{line.employeeName}</TableCell>
                <TableCell>{line.employeeCode}</TableCell>
                {group.columns.map(c => <TableCell key={c.head}>{c.cell(line, texts)}</TableCell>)}
                {onOpen && (
                  <TableCell className="text-right">
                    <Button variant="outline" size="sm" aria-label={`Open ${line.employeeName}`} onClick={() => onOpen(line)}>Open</Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {rows.length > SHOWN && (
        <Button variant="link" size="sm" className="px-0" onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</Button>
      )}
    </details>
  );
}

/** Every warning on the sheet, grouped by kind. `onOpen` is left out once the sheet can no longer be changed. */
export function WarningsSection({ lines, onOpen }: { lines: DraftLine[]; onOpen?(line: DraftLine): void }) {
  const people = lines.filter(l => l.warnings.length > 0).length;
  if (people === 0) return null;
  const groups = [...GROUPS, OTHER]
    .map(group => ({
      group,
      rows: lines.map(line => ({ line, texts: line.warnings.filter(group.matches) })).filter(r => r.texts.length > 0),
    }))
    .filter(g => g.rows.length > 0);
  return (
    <Card data-testid="warnings-section">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base text-amber-600"><TriangleAlert className="h-4 w-4" />Warnings to check</CardTitle>
        <CardDescription>
          {people} {people === 1 ? 'person' : 'people'}. One person can appear under more than one warning. Warnings do not stop you from finalising, except negative net pay.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {groups.map(({ group, rows }, i) => <GroupBlock key={group.key} group={group} rows={rows} startOpen={i < 2} onOpen={onOpen} />)}
      </CardContent>
    </Card>
  );
}
