// Tells search engines about the upcoming Study Hall sessions (schema.org Event data).
// It reads the same schedule the page uses, so the dates never go stale.
import { SESSIONS, STUDY_TIMEZONE } from "/study-schedule.js";

const pad = (n) => String(n).padStart(2, "0");

// "-05:00" or "-04:00": the Eastern offset on a given calendar date.
function easternOffset(ymd, hhmm) {
  const guess = new Date(`${ymd}T${hhmm}:00Z`);
  const name = new Intl.DateTimeFormat("en-US", { timeZone: STUDY_TIMEZONE, timeZoneName: "shortOffset" })
    .formatToParts(guess).find((p) => p.type === "timeZoneName")?.value || "GMT-5";
  const m = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  return m ? `${m[1]}${pad(Number(m[2]))}:${m[3] || "00"}` : "-05:00";
}

function upcomingSessions(days = 28, now = new Date()) {
  const todayYmd = new Intl.DateTimeFormat("en-CA", { timeZone: STUDY_TIMEZONE }).format(now);
  const [y, mo, d] = todayYmd.split("-").map(Number);
  const out = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.UTC(y, mo - 1, d + i, 12));
    const ymd = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
    for (const s of SESSIONS) {
      if (s.day !== day.getUTCDay()) continue;
      const offset = easternOffset(ymd, s.start);
      const start = `${ymd}T${s.start}:00${offset}`;
      const end = `${ymd}T${s.end}:00${offset}`;
      if (new Date(end) <= now) continue; // already over
      out.push({ ...s, start, end });
    }
  }
  return out;
}

const organizer = { "@type": "Organization", name: "PreRounds", url: "https://prerounds.org/" };
const events = upcomingSessions().map((s) => ({
  "@context": "https://schema.org",
  "@type": "EducationEvent",
  name: `PreRounds Founding Study Hall (${s.label})`,
  description: "A free, quiet online study session for future doctors. Cameras on, microphones muted until you choose to speak, and a shared 50-minute focus timer. Bring your MCAT prep, coursework, or applications. Nothing is recorded.",
  startDate: s.start,
  endDate: s.end,
  eventStatus: "https://schema.org/EventScheduled",
  eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
  location: { "@type": "VirtualLocation", url: "https://prerounds.org/study" },
  image: ["https://prerounds.org/og.png"],
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD", availability: "https://schema.org/InStock", url: "https://prerounds.org/study" },
  organizer,
  performer: organizer,
}));

if (events.length) {
  const tag = document.createElement("script");
  tag.type = "application/ld+json";
  tag.textContent = JSON.stringify(events);
  document.head.appendChild(tag);
}
