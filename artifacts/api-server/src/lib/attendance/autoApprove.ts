/**
 * Which check-ins and check-outs wait for a person to look at the selfie.
 *
 * A normal one is approved by itself, so the "Needs review" list shows only the unusual ones:
 *  - the location was verified (every recorded one is: a failed location is refused, never recorded), and
 *  - a check-in was on time, or it is a check-out, and
 *  - it is a date inside an academic year (not one the admin allowed outside the year).
 * A late arrival, a day with no shift and anything outside the academic year still wait for review.
 *
 * Approving only labels the record. Attendance, alerts and leave never wait for a review, so this changes
 * who has to look, not what counts. The selfie stays private and can still be opened for any record.
 */

export type ReviewDecision = { status: 'APPROVED'; note: string } | { status: 'PENDING'; note: null };

export const AUTO_APPROVED_NOTE = 'Approved automatically: location verified and on time';

export function decideReview(input: {
  enabled: boolean;
  eventType: 'IN' | 'OUT';
  punctuality: 'ON_TIME' | 'LATE' | 'NO_SHIFT' | 'NOT_APPLICABLE';
  outsideAcademicYear: boolean;
}): ReviewDecision {
  const normal = input.enabled && !input.outsideAcademicYear
    && (input.eventType === 'OUT' || input.punctuality === 'ON_TIME');
  return normal ? { status: 'APPROVED', note: AUTO_APPROVED_NOTE } : { status: 'PENDING', note: null };
}
