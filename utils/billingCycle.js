// Billing cycle for the monthly order limit.
// Cycle starts on the same day-of-month as the client's start_date,
// at midnight Sri Lanka time (UTC+5:30). If a month is shorter (e.g. the 31st),
// the last day of that month is used.
const OFFSET = 330 * 60000; // Sri Lanka = UTC+5:30

function cycleRange(startDate, now = new Date()) {
  const day = parseInt(String(startDate || '').slice(8, 10), 10) || 1;
  const local = new Date(now.getTime() + OFFSET);
  const y = local.getUTCFullYear();
  let m = local.getUTCMonth();

  const at = (mm) => {
    const last = new Date(Date.UTC(y, mm + 1, 0)).getUTCDate();
    return Date.UTC(y, mm, Math.min(day, last)) - OFFSET;
  };

  let start = at(m);
  if (start > now.getTime()) { m -= 1; start = at(m); }
  const next = at(m + 1);
  return { start: new Date(start), next: new Date(next) };
}

module.exports = { cycleRange };
