// When the venue opens again, for "closed for tonight" messages. In the venue's time zone when
// the box gives one (a TV's browser may run on another zone), else this device's.

function inZone(tz: string | undefined, opts: Intl.DateTimeFormatOptions) {
  try {
    return new Intl.DateTimeFormat("en-US", { ...opts, ...(tz ? { timeZone: tz } : {}) });
  } catch {
    return new Intl.DateTimeFormat("en-US", opts);
  }
}

/** "at 6:00 PM" today, "tomorrow at 6:00 PM", or "Friday at 6:00 PM". */
export function whenOpens(iso: string, tz?: string, now = Date.now()): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "soon";
  const time = inZone(tz, { hour: "numeric", minute: "2-digit" }).format(t);
  // Calendar days apart in that zone (en-CA formats as YYYY-MM-DD).
  const date = (d: number | Date) => {
    try {
      return Date.parse(new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(tz ? { timeZone: tz } : {}) }).format(d));
    } catch {
      return Date.parse(new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(d));
    }
  };
  const days = Math.round((date(t) - date(now)) / 86_400_000);
  if (days <= 0) return `at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  return `${inZone(tz, { weekday: "long" }).format(t)} at ${time}`;
}
