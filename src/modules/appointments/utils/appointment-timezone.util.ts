import { BadRequestException } from '@nestjs/common';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function assertValidDateString(dateStr: string, field = 'date'): string {
  const clean = String(dateStr || '').trim();
  if (!DATE_REGEX.test(clean)) {
    throw new BadRequestException({
      code: 'INVALID_DATE_FORMAT',
      message: `${field} must be formatted as YYYY-MM-DD`,
    });
  }
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new BadRequestException({
      code: 'INVALID_DATE_VALUE',
      message: `${field} ("${clean}") is not a valid calendar date`,
    });
  }
  return clean;
}

export function assertValidTimeString(timeStr: string, field = 'time'): string {
  const clean = String(timeStr || '').trim();
  if (!TIME_REGEX.test(clean)) {
    throw new BadRequestException({
      code: 'INVALID_TIME_FORMAT',
      message: `${field} must be formatted as HH:mm (24-hour)`,
    });
  }
  return clean;
}

export function parseDateOnlyUtc(dateStr: string): Date {
  const clean = assertValidDateString(dateStr);
  const [y, m, d] = clean.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
}

export function timeStringToMinutes(timeStr: string): number {
  const clean = assertValidTimeString(timeStr);
  const [h, m] = clean.split(':').map(Number);
  return h * 60 + m;
}

export function minutesToTimeString(minutes: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(minutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Computes timezone offset in milliseconds (local - UTC) at a given UTC instant.
 */
function getTimezoneOffsetMs(utcDate: Date, timezone: string): number {
  const tz = timezone || 'Asia/Kolkata';
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(utcDate);
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  const asUtc = Date.UTC(
    map.year,
    map.month - 1,
    map.day,
    hour,
    map.minute,
    map.second,
    0,
  );
  return asUtc - utcDate.getTime();
}

/**
 * Converts a salon-local date ("YYYY-MM-DD") and time ("HH:mm") in `timezone`
 * into an exact UTC Date instant (handles positive/negative offsets and DST).
 */
export function localDateTimeToUtc(
  dateStr: string,
  timeStr: string,
  timezone: string,
): Date {
  const cleanDate = assertValidDateString(dateStr);
  const cleanTime = assertValidTimeString(timeStr);
  const [y, m, d] = cleanDate.split('-').map(Number);
  const [hh, mm] = cleanTime.split(':').map(Number);

  const naiveUtcMs = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  // Two-pass refinement handles DST transitions accurately
  const offset1 = getTimezoneOffsetMs(new Date(naiveUtcMs), timezone);
  const approxUtc = new Date(naiveUtcMs - offset1);
  const offset2 = getTimezoneOffsetMs(approxUtc, timezone);
  return new Date(naiveUtcMs - offset2);
}

/**
 * Converts a UTC Date into salon-local date/time components in `timezone`.
 */
export function utcToLocalComponents(
  utcDate: Date,
  timezone: string,
): {
  dateStr: string;
  timeStr: string;
  minutesFromMidnight: number;
  dayOfWeek: number;
} {
  const tz = timezone || 'Asia/Kolkata';
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(utcDate);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value;
    }
  }
  const hourNum = Number(map.hour) % 24;
  const minNum = Number(map.minute);
  const dateStr = `${map.year}-${map.month}-${map.day}`;
  const timeStr = `${String(hourNum).padStart(2, '0')}:${String(minNum).padStart(2, '0')}`;
  const localAsUtc = new Date(
    Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day)),
  );
  return {
    dateStr,
    timeStr,
    minutesFromMidnight: hourNum * 60 + minNum,
    dayOfWeek: localAsUtc.getUTCDay(),
  };
}

export function getLocalTodayDateStr(timezone: string, now: Date = new Date()): string {
  return utcToLocalComponents(now, timezone).dateStr;
}
