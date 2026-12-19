/**
 * Computes UTC boundaries [dayStartUtc, dayEndUtc) for the current calendar day
 * in the organization's configured IANA timezone (e.g. 'Asia/Kolkata', 'America/New_York').
 * Falls back safely to 'Asia/Kolkata' if an invalid timezone string is encountered.
 */
export function getZonedDayBoundsUtc(
  timezone = 'Asia/Kolkata',
  referenceDate: Date = new Date(),
): {
  timezone: string;
  localDateStr: string;
  dayStartUtc: Date;
  dayEndUtc: Date;
} {
  let validTz = timezone || 'Asia/Kolkata';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: validTz }).format(referenceDate);
  } catch {
    validTz = 'Asia/Kolkata';
  }

  const dateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: validTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const localDateStr = dateFormatter.format(referenceDate); // YYYY-MM-DD
  const [year, month, day] = localDateStr.split('-').map(Number);

  // Determine timezone offset in ms at the local noon to avoid DST midnight edge ambiguity
  const noonUtc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const tzOffsetMs = getTimeZoneOffsetMs(validTz, noonUtc);

  const dayStartUtc = new Date(Date.UTC(year, month - 1, day, 0, 0, 0) - tzOffsetMs);
  const dayEndUtc = new Date(dayStartUtc.getTime() + 24 * 60 * 60 * 1000);

  return {
    timezone: validTz,
    localDateStr,
    dayStartUtc,
    dayEndUtc,
  };
}

function getTimeZoneOffsetMs(timeZone: string, date: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);

  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  const asUtc = Date.UTC(map.year, map.month - 1, map.day, hour, map.minute, map.second);
  return asUtc - date.getTime();
}
