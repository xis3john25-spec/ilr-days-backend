// Calendar days in the reporting time zone, so "today" in the dashboard means
// your today.
export function dayTools(timeZone = 'Asia/Kolkata') {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayKey = (ms) => format.format(new Date(ms));
  const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  // The last `n` days ending today, oldest first.
  const lastDays = (n, now = Date.now()) => {
    const today = dayKey(now);
    return Array.from({ length: n }, (_, i) => addDays(today, i - n + 1));
  };
  return { timeZone, dayKey, addDays, lastDays };
}
