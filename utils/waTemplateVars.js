// WhatsApp template variables of a Let's Run event.
//
// A template can have ANY number of variables in ANY order. In Create / Edit Event the
// admin lists, in order, what {{1}}, {{2}}, {{3}} ... of the approved template are, using
// the keys below (comma separated), e.g.
//     name, title, longDate, time, distance, venue, mapLink, passLink
// so a new template never needs a code change.
const WA_VAR_KEYS = [
  { key: "name", label: "Runner name" },
  { key: "title", label: "Message title (event WhatsApp title / LET'S RUN <edition>)" },
  { key: "event", label: "Event name (Let's Run)" },
  { key: "edition", label: "Edition (e.g. 11.0)" },
  { key: "date", label: "Date 13-12-2026" },
  { key: "longDate", label: "Date Sunday, 13th December 2026" },
  { key: "time", label: "Start time" },
  { key: "distance", label: "Distance text of the event (3 KM / 5 KM)" },
  { key: "runnerDistance", label: "Distance the runner chose (5 KM)" },
  { key: "venue", label: "Venue name + address" },
  { key: "venueName", label: "Venue name only" },
  { key: "address", label: "Address only" },
  { key: "mapLink", label: "Google Maps link" },
  { key: "dressCode", label: "Dress code" },
  { key: "passLink", label: "Pass link (/ticket?qr=...)" },
  { key: "qrId", label: "Invitation ID" },
  { key: "regNo", label: "Registration number" },
  { key: "guests", label: "Number of guests (1)" },
];

const VALID = new Set(WA_VAR_KEYS.map((v) => v.key));
const byLower = new Map(WA_VAR_KEYS.map((v) => [v.key.toLowerCase(), v.key]));

// Registration "confirmed" message (what was hard coded before).
const DEFAULT_DETAILS_VARS = ["name", "title", "longDate", "time", "distance", "venue", "mapLink", "passLink"];
// Attendance reminder of an event template (what was hard coded before).
const DEFAULT_REMINDER_VARS = ["name", "date", "time"];

// "Name, title ,date" -> { keys: ["name","title","date"], invalid: [] }
const parseVarKeys = (value) => {
  const keys = [];
  const invalid = [];
  String(value || "")
    .split(/[,\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .forEach((raw) => {
      const key = byLower.get(raw.toLowerCase());
      if (key) keys.push(key);
      else invalid.push(raw);
    });
  return { keys, invalid };
};

// Throws for a typo so the admin sees it when saving the event instead of a failed message.
const normalizeVarKeys = (value, fieldLabel) => {
  const { keys, invalid } = parseVarKeys(value);
  if (invalid.length) {
    throw new Error(
      `${fieldLabel}: unknown variable "${invalid.join('", "')}". Allowed: ${WA_VAR_KEYS.map((v) => v.key).join(", ")}`
    );
  }
  return keys.join(", ");
};

module.exports = {
  WA_VAR_KEYS,
  VALID_KEYS: VALID,
  DEFAULT_DETAILS_VARS,
  DEFAULT_REMINDER_VARS,
  parseVarKeys,
  normalizeVarKeys,
};
