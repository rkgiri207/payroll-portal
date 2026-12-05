import { PageHeader } from '@/components/page-header';
import { AccessMessage } from '@/pages/attendance/setup';
import { EmployeesTab } from '@/pages/attendance/employees-tab';
import { useMe } from '@/pages/attendance/use-attendance';

/** The one place to see and fix everything about the people: campus, shift, WhatsApp number, salary set-up and bank details. */
export default function EmployeesPage() {
  const me = useMe();
  if (me.isError) return <AccessMessage error={me.error} />;
  return (
    <div className="space-y-6" data-testid="page-employees">
      <PageHeader title="Employees" subtitle="Everyone in one list. The red labels show what still needs fixing." trail={[{ label: 'Employees' }]} />
      <EmployeesTab standalone />
    </div>
  );
}
