/**
 * SQL for "which shift group does this person follow here on this date". ONE definition, used by the check-in and
 * manual-entry loaders and by the shared "who is expected" rule, so they can never disagree.
 *
 * A temporary swap (an assignment with an end date) wins over a permanent one; among permanent ones the latest start
 * wins; a person with no assignment, or one for another campus, follows their campus's default group.
 * Each argument is an SQL expression (a column or a placeholder such as `$1::date`). The inner tables use their own
 * aliases (esa, sg, dg) so they can never be confused with the aliases of the query this is placed in.
 */
export const groupOf = (employee: string, campus: string, date: string): string => `coalesce(
    (select esa.group_id from employee_shift_assignments esa join shift_groups sg on sg.id = esa.group_id
      where esa.employee_id = ${employee} and sg.campus_id = ${campus}
        and esa.start_date <= ${date} and (esa.end_date is null or esa.end_date >= ${date})
      order by (esa.kind = 'TEMPORARY') desc, esa.start_date desc, esa.id desc limit 1),
    (select dg.id from shift_groups dg where dg.campus_id = ${campus} and dg.is_default limit 1))`;
