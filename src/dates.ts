// Small date utilities. Oura "daily_*" endpoints use YYYY-MM-DD date params;
// the heartrate endpoint uses ISO datetime params.

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Resolve "today", "yesterday", or a YYYY-MM-DD string to YYYY-MM-DD. */
export function resolveDate(input: string | undefined, fallbackDaysAgo = 0): string {
  if (!input || input.trim() === "") {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - fallbackDaysAgo);
    return isoDate(d);
  }
  const lower = input.trim().toLowerCase();
  if (lower === "today") return isoDate(new Date());
  if (lower === "yesterday") {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 1);
    return isoDate(d);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(lower)) return lower;
  throw new Error(`Invalid date '${input}'. Use 'today', 'yesterday', or YYYY-MM-DD.`);
}

/** Convert a YYYY-MM-DD date to an ISO datetime at the start (00:00:00Z) or end (23:59:59Z). */
export function toDateTime(date: string, endOfDay = false): string {
  return endOfDay ? `${date}T23:59:59+00:00` : `${date}T00:00:00+00:00`;
}
