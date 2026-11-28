// Only the fields below are ever stored. Anything else is dropped.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TRIPS = 2000;

class Invalid extends Error {}

function str(value, max, field) {
  if (typeof value !== 'string' || value.length > max) throw new Invalid(`Invalid ${field}`);
  return value;
}

function date(value, field) {
  if (typeof value !== 'string' || !DATE.test(value)) throw new Invalid(`Invalid ${field}`);
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new Invalid(`Invalid ${field}`);
  return value;
}

export function cleanData(data) {
  const profile = data?.profile;
  if (!profile || !Array.isArray(data.trips) || data.trips.length > MAX_TRIPS) throw new Invalid('Invalid data');
  return {
    profile: {
      name: str(profile.name, 100, 'name'),
      fullName: str(profile.fullName, 200, 'full name'),
      routeId: str(profile.routeId, 40, 'route'),
      startDate: date(profile.startDate, 'start date'),
    },
    onboarded: data.onboarded === true,
    trips: data.trips.map((t) => ({
      id: str(t?.id, 60, 'trip id'),
      countryCode: str(t.countryCode, 3, 'country'),
      leave: date(t.leave, 'leave date'),
      back: date(t.back, 'return date'),
      reason: str(t.reason, 40, 'reason'),
      notes: str(t.notes, 500, 'notes'),
      source: str(t.source, 20, 'source'),
    })),
  };
}

// The languages the app is translated into.
export const LANGUAGES = ['en', 'ar', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'es', 'fa', 'fi', 'fr', 'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'kn', 'ko', 'ms', 'nb', 'nl', 'pa', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'ur', 'vi', 'zh-Hans', 'zh-Hant'];

export function cleanLanguage(value) {
  if (!LANGUAGES.includes(value)) throw new Invalid('Invalid language');
  return value;
}

export const isInvalid = (e) => e instanceof Invalid;
