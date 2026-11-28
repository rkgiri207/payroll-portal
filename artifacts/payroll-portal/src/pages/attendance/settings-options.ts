/** The "longest single permission" choices: 5 minutes up to 2 hours in 5-minute steps. Longer than that is a leave. */
export const PERMISSION_STEP_MINUTES = 5;
export const PERMISSION_MAX_MINUTES = 120;
/** What the Settings screen shows when nothing valid is saved (the server then uses 2 hours too). */
export const PERMISSION_DEFAULT_MINUTES = 120;

/** "5 minutes", "1 hour", "1 hour 15 minutes". */
export function minutesLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h} hour${h === 1 ? '' : 's'}${m ? ` ${m} minute${m === 1 ? '' : 's'}` : ''}`;
}

export const permissionMinuteOptions: { value: string; label: string }[] = [
  ...Array.from({ length: PERMISSION_MAX_MINUTES / PERMISSION_STEP_MINUTES }, (_, i) => {
    const minutes = (i + 1) * PERMISSION_STEP_MINUTES;
    return { value: String(minutes), label: minutesLabel(minutes) };
  }),
];
