// UTC date keys for usage counting. Pure.

function pad_2(value: number): string {
  return String(value).padStart(2, "0");
}

/** "YYYY-MM" in UTC. */
export function month_key(date: Date): string {
  return `${date.getUTCFullYear()}-${pad_2(date.getUTCMonth() + 1)}`;
}

/** "YYYY-MM-DD" in UTC. */
export function day_key(date: Date): string {
  return `${month_key(date)}-${pad_2(date.getUTCDate())}`;
}

/** First day of the next UTC month as "YYYY-MM-DD". */
export function resets_on(date: Date): string {
  const next_month = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  return day_key(next_month);
}
