const IST_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Converts a Date to an IST calendar string YYYY-MM-DD
 */
function toISTDateKey(date = new Date()) {
  const d = new Date(date);
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  return ist.toISOString().slice(0, 10);
}

/**
 * Formats a Date in IST human-readable format
 */
function formatIST(date) {
  if (!date) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(date));
}

/**
 * Returns start and end Date (UTC) for an IST dateKey YYYY-MM-DD
 */
function getISTDayBounds(date = new Date()) {
  const key = typeof date === 'string' ? date : toISTDateKey(date);
  const startUtc = new Date(`${key}T00:00:00.000+05:30`);
  const endUtc = new Date(`${key}T23:59:59.999+05:30`);
  return { start: startUtc, end: endUtc, dateKey: key };
}

/**
 * Returns { start, end } Date range in IST for dashboard & report presets:
 * today | yesterday | last7 | last30 | this_month | previous_month | custom | all
 */
function getDateRange(preset = 'this_month', customStart, customEnd) {
  const now = new Date();
  const todayKey = toISTDateKey(now);
  const [year, month, day] = todayKey.split('-').map(Number);

  switch (preset) {
    case 'today':
      return getISTDayBounds(todayKey);

    case 'yesterday': {
      const y = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      return getISTDayBounds(toISTDateKey(y));
    }

    case 'last7': {
      const s = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
      const start = getISTDayBounds(toISTDateKey(s)).start;
      const end = getISTDayBounds(todayKey).end;
      return { start, end };
    }

    case 'last30': {
      const s = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
      const start = getISTDayBounds(toISTDateKey(s)).start;
      const end = getISTDayBounds(todayKey).end;
      return { start, end };
    }

    case 'this_month': {
      const mm = String(month).padStart(2, '0');
      const start = new Date(`${year}-${mm}-01T00:00:00.000+05:30`);
      const end = getISTDayBounds(todayKey).end;
      return { start, end };
    }

    case 'previous_month': {
      const prevMonth = month === 1 ? 12 : month - 1;
      const prevYear = month === 1 ? year - 1 : year;
      const mm = String(prevMonth).padStart(2, '0');
      const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
      const start = new Date(`${prevYear}-${mm}-01T00:00:00.000+05:30`);
      const end = new Date(`${prevYear}-${mm}-${String(lastDay).padStart(2, '0')}T23:59:59.999+05:30`);
      return { start, end };
    }

    case 'custom': {
      const start = customStart ? new Date(`${customStart}T00:00:00.000+05:30`) : new Date(0);
      const end = customEnd ? new Date(`${customEnd}T23:59:59.999+05:30`) : getISTDayBounds(todayKey).end;
      return { start, end };
    }

    case 'all':
    default:
      return { start: null, end: null };
  }
}

/**
 * Checks if checkInTime (UTC Date) is after cutoffHHMM in IST (e.g., "10:15")
 */
function isLateIST(checkInDate, cutoffHHMM = '10:15') {
  const ist = new Date(new Date(checkInDate).getTime() + IST_OFFSET_MS);
  const hh = ist.getUTCHours();
  const mm = ist.getUTCMinutes();
  const [cutH, cutM] = cutoffHHMM.split(':').map(Number);
  return hh > cutH || (hh === cutH && mm > cutM);
}

module.exports = {
  IST_TIMEZONE,
  toISTDateKey,
  formatIST,
  getISTDayBounds,
  getDateRange,
  isLateIST,
};
