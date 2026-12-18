const DAY = 86_400_000;

/** Whole days from today (local calendar) to an ISO date. Negative = in the past. */
export function daysUntil(iso: string, now: Date = new Date()): number {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const target = Date.UTC(y, m - 1, d);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / DAY);
}

export function countdown(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days > 0) return `in ${days} days`;
  if (days === -1) return "since yesterday";
  return `${-days} days ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function shortDate(iso: string): { day: string; month: string; year: string } {
  const [y, m, d] = iso.split("-");
  return { day: String(Number(d)), month: MONTHS[Number(m) - 1] ?? "", year: y ?? "" };
}
