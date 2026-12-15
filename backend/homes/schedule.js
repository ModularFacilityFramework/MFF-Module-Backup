// When to count: chosen weekdays (Monday = 1 ... Sunday = 7) at one time, in the
// server's own time zone.
const LATE_MS = 60 * 60 * 1000;

// The scheduled moment on the day `offset` days from `now`, or null.
function slot(settings, now, offset) {
  const [hours, minutes] = settings.time.split(':').map(Number);
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hours, minutes);
  return settings.days.includes(at.getDay() || 7) ? at : null;
}

function nextCount(settings, now) {
  for (let day = 0; day <= 7; day += 1) {
    const at = slot(settings, now, day);
    if (at && at > now) return at;
  }
  return null;
}

// Due for up to an hour after its time, once. A moment missed by more than that
// (the backend was off) waits for the next one, so no count starts by day. A
// moment from before the settings were saved does not count either.
function isDue(settings, now, lastStart) {
  return [0, -1].some(day => {
    const at = slot(settings, now, day);
    return Boolean(at) && at <= now && now - at < LATE_MS &&
      (!lastStart || lastStart < at) && (!settings.savedAt || settings.savedAt <= at);
  });
}

module.exports = { nextCount, isDue };
