// Founding Study Hall schedule, shared by the study page and the server.
// Times are US Eastern. Change sessions here and both sides follow.
export const STUDY_TIMEZONE = "America/New_York";

export const SESSIONS = [
  { day: 4, start: "09:00", end: "11:00", label: "Thursday morning" },
  { day: 4, start: "20:00", end: "22:00", label: "Thursday night" },
];

// The three floors (drop-in tables). null means open every day, around the clock.
// To limit the hours, use Eastern times like { start: "06:00", end: "24:00" }.
export const FLOOR_HOURS = null;

// Microphones. On the Quiet floor nobody can use one. Everywhere else members arrive muted and may
// unmute whenever they choose; what differs between floors is the custom, not a lock.
export const OPEN_MIC_RULE = "Cameras on. Microphones start muted, and you can unmute whenever you want to speak.";

export const FLOORS = [
  { id: "quiet", level: 3, name: "Quiet floor", short: "Quiet", blurb: "Cameras on, microphones off. Silent, focused work.", mic: "never",
    rule: "Cameras on, microphones off." },
  { id: "collab", level: 2, name: "Collaborative floor", short: "Collaborative", blurb: "Brief check-ins and quick questions while you work.", mic: "open",
    rule: OPEN_MIC_RULE + " Quick questions and check-ins are welcome." },
  { id: "social", level: 1, name: "Social floor", short: "Social", blurb: "Conversation on breaks, focused study in between.", mic: "open",
    rule: OPEN_MIC_RULE + " Save longer conversation for the breaks." },
];

// The Thursday Study Hall is quiet by default, but members may unmute whenever they choose.
export const HALL_RULE = OPEN_MIC_RULE;

// Doors open this many minutes before a session starts.
export const EARLY_MINUTES = 10;

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

// Day of week and minutes since midnight in Eastern time for a given instant.
export function easternNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: STUDY_TIMEZONE,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type).value;
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

// Are the floors open at this moment?
export function floorsOpen(date = new Date()) {
  if (!FLOOR_HOURS) return true;
  const { minutes } = easternNow(date);
  return minutes >= toMinutes(FLOOR_HOURS.start) && minutes < toMinutes(FLOOR_HOURS.end);
}

// Every room runs on the same rhythm: 50 minutes of focus, then a 10-minute break.
// Floors follow the clock (focus from :00 to :50). Booked rooms count from their start time.
// Returns { phase: "focus" | "break" | "soon", secondsLeft } for a moment in time.
export function rhythm(nowMs = Date.now(), anchorMs = 0) {
  const secs = Math.floor((nowMs - anchorMs) / 1000);
  if (secs < 0) return { phase: "soon", secondsLeft: -secs };
  const inCycle = secs % 3600;
  return inCycle < 3000
    ? { phase: "focus", secondsLeft: 3000 - inCycle }
    : { phase: "break", secondsLeft: 3600 - inCycle };
}

// The session that is open right now (including the early-entry window), or null.
export function openSession(date = new Date()) {
  const { day, minutes } = easternNow(date);
  for (const s of SESSIONS) {
    if (s.day !== day) continue;
    const start = toMinutes(s.start);
    const end = toMinutes(s.end);
    if (minutes >= start - EARLY_MINUTES && minutes < end) {
      return { ...s, minutesLeft: end - minutes, startsIn: Math.max(0, start - minutes) };
    }
  }
  return null;
}

// Minutes until the next session starts (from now), plus that session.
export function nextSession(date = new Date()) {
  const { day, minutes } = easternNow(date);
  let best = null;
  for (const s of SESSIONS) {
    let delta = (s.day - day) * 1440 + toMinutes(s.start) - minutes;
    if (delta <= 0) delta += 7 * 1440;
    if (!best || delta < best.inMinutes) best = { ...s, inMinutes: delta };
  }
  return best;
}

export function formatTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, "0")} ${suffix}` : `${h12} ${suffix}`;
}

export function describeSession(s) {
  return `${DAY_NAMES[s.day]}s, ${formatTime(s.start)}–${formatTime(s.end)} ET`;
}
