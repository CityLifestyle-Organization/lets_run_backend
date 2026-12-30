// Event (edition) tags of the Contact Book: a contact gets the tag of every
// edition its number has REGISTERED for. Computed from the registrations, so
// old data is tagged too.
const Event = require("../models/event.model");
const RunRegistration = require("../models/runRegistration.model");
const { normalizeMobileNumber } = require("../utils/normalizeMobileNumber");

const toLocal = (value) => (normalizeMobileNumber(value) || "").slice(2);
const nameOf = (event) => String(event.edition || event.title || "").trim();

const allEvents = () => Event.find({}).select("edition title").lean();

const getEventTags = async () => {
  const ids = await RunRegistration.distinct("eventId", { status: "registered" });
  const used = new Set(ids.map(String));
  const names = (await allEvents()).filter((e) => used.has(String(e._id))).map(nameOf);
  return [...new Set(names.filter(Boolean))].sort((a, b) => a.localeCompare(b));
};

// Adds the numbers of the picked tags to the list filters. Several tags are
// joined with "|~|"; a contact with ANY of them matches.
const withEventTag = async (query = {}) => {
  if (!query.eventTag) return query;
  const picked = new Set(String(query.eventTag).split("|~|"));
  const eventIds = (await allEvents()).filter((e) => picked.has(nameOf(e))).map((e) => e._id);
  const numbers = await RunRegistration.distinct("mobileNumber", {
    eventId: { $in: eventIds },
    status: "registered",
  });
  return { ...query, eventTagMobiles: numbers.map(toLocal).filter(Boolean) };
};

const attachEventTags = async (contacts) => {
  const mobiles = contacts.map((c) => c.mobile).filter(Boolean);
  if (!mobiles.length) return;
  const [rows, events] = await Promise.all([
    RunRegistration.find({
      mobileNumber: { $in: mobiles.flatMap((n) => [n, `91${n}`, `+91${n}`]) },
      status: "registered",
    })
      .select("mobileNumber eventId")
      .lean(),
    allEvents(),
  ]);
  const names = new Map(events.map((e) => [String(e._id), nameOf(e)]));
  const byMobile = new Map();
  rows.forEach((row) => {
    const name = names.get(String(row.eventId));
    if (!name) return;
    const key = toLocal(row.mobileNumber);
    byMobile.set(key, (byMobile.get(key) || new Set()).add(name));
  });
  contacts.forEach((c) => {
    c.eventTags = [...(byMobile.get(c.mobile) || [])];
  });
};

module.exports = { getEventTags, withEventTag, attachEventTags };
