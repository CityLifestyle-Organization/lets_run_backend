// services/contactBook.service.js
//
// Contact Book of Let's Run (own database, collection "contactbooks").
//
//   syncRegistration()  - called when a person REGISTERS (never throws)
//   listContacts()      - admin list: page / limit / search
//   updateContact()     - admin edit of name / email
//   deleteContacts()    - admin delete (ids)
//   exportContacts()    - Excel
//   backfillFromRegistrations() - one-time: put everybody who already
//                         registered into the Contact Book
const ContactBook = require("../models/contactBook.model");
const AppError = require("../utils/AppError");
const { normalizeMobileNumber } = require("../utils/normalizeMobileNumber");
const { mergeNames } = require("../utils/mergeNames");

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cleanName = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const escapeRegex = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toLocal = (value) => (normalizeMobileNumber(value) || "").slice(2);
const sameText = (a, b) => cleanName(a).toLowerCase() === cleanName(b).toLowerCase();

const serialize = (doc) => ({
  _id: doc._id,
  name: doc.name,
  mobile: doc.mobile,
  email: doc.email || "",
  namesSeen: doc.namesSeen || [],
  registrationCount: doc.registrationCount || 0,
  firstRegisteredAt: doc.firstRegisteredAt,
  lastRegisteredAt: doc.lastRegisteredAt,
  source: doc.source,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

/* ---------- called from the registration flow ---------- */

// { name, mobile, email, registeredAt? }
//   number not saved yet -> new row
//   number already saved -> NO new row: names merged, empty email filled,
//                           registration counter + last date updated
const upsertOne = async ({ name, mobile, email, registeredAt, countIt = true, source = "registration" }) => {
  const local = toLocal(mobile);
  const incomingName = cleanName(name);
  if (!local || !incomingName) return { skipped: true };

  const cleanEmail = String(email || "").trim().toLowerCase();
  const validEmail = EMAIL_RX.test(cleanEmail) ? cleanEmail : "";
  const when = registeredAt ? new Date(registeredAt) : new Date();

  let doc = await ContactBook.findOne({ mobile: local });

  if (!doc) {
    try {
      await ContactBook.create({
        name: incomingName,
        mobile: local,
        email: validEmail,
        namesSeen: [incomingName],
        registrationCount: countIt ? 1 : 0,
        firstRegisteredAt: when,
        lastRegisteredAt: when,
        source,
      });
      return { created: true };
    } catch (error) {
      if (error.code !== 11000) throw error;
      // another request saved the same number a moment ago -> fall through and merge
      doc = await ContactBook.findOne({ mobile: local });
      if (!doc) throw error;
    }
  }

  const set = {};
  const merged = mergeNames(doc.name, incomingName);
  if (merged && merged !== doc.name) set.name = merged;
  if (validEmail && !doc.email) set.email = validEmail;
  if (!(doc.namesSeen || []).some((n) => sameText(n, incomingName))) {
    set.namesSeen = [...(doc.namesSeen || []), incomingName];
  }
  if (!doc.firstRegisteredAt || when < doc.firstRegisteredAt) set.firstRegisteredAt = when;
  if (!doc.lastRegisteredAt || when > doc.lastRegisteredAt) set.lastRegisteredAt = when;

  const update = { $set: set };
  if (countIt) update.$inc = { registrationCount: 1 };

  await ContactBook.updateOne({ _id: doc._id }, update);
  return { merged: true };
};

// Never throws: a Contact Book problem must never break a registration.
const syncRegistration = async (data = {}) => {
  try {
    return await upsertOne(data);
  } catch (error) {
    console.error("[contact-book] sync failed:", error.message);
    return { error: error.message };
  }
};

/* ---------- admin ---------- */

const buildFilter = (query = {}) => {
  const filter = {};
  const search = cleanName(query.search);
  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    const digits = search.replace(/\D/g, "");
    const or = [{ name: rx }, { email: rx }, { namesSeen: rx }];
    if (digits.length >= 3) or.push({ mobile: new RegExp(escapeRegex(digits.slice(-10))) });
    filter.$or = or;
  }
  return filter;
};

const listContacts = async (query = {}) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limitRaw = parseInt(query.limit, 10);
  const all = limitRaw === 0 || limitRaw >= 100000 || String(query.limit).toLowerCase() === "all";
  const limit = all ? 0 : Math.min(Math.max(limitRaw || 10, 1), 500);

  const filter = buildFilter(query);
  const total = await ContactBook.countDocuments(filter);

  let cursor = ContactBook.find(filter).sort({ createdAt: -1, _id: -1 });
  if (limit) cursor = cursor.skip((page - 1) * limit).limit(limit);
  const docs = await cursor;

  return {
    items: docs.map(serialize),
    total,
    totalPages: limit ? Math.max(1, Math.ceil(total / limit)) : 1,
    page: limit ? page : 1,
  };
};

// body: { name?, email? }  (mobile is the key and is not edited)
const updateContact = async (id, body = {}) => {
  const doc = await ContactBook.findById(id);
  if (!doc) throw new AppError("Contact not found.", 404);

  if (body.name !== undefined) {
    const name = cleanName(body.name);
    if (!name) throw new AppError("Name is required.", 400);
    if (name.length > 200) throw new AppError("Name is too long.", 400);
    doc.name = name;
    if (!(doc.namesSeen || []).some((n) => sameText(n, name))) doc.namesSeen = [...doc.namesSeen, name];
  }

  if (body.email !== undefined) {
    const email = String(body.email || "").trim().toLowerCase();
    if (email && !EMAIL_RX.test(email)) throw new AppError("Enter a valid email address.", 400);
    doc.email = email;
  }

  doc.source = doc.source === "registration" ? "registration" : "manual";
  await doc.save();
  return serialize(doc);
};

const deleteContacts = async (ids) => {
  const list = (Array.isArray(ids) ? ids : []).filter((x) => /^[a-f0-9]{24}$/i.test(String(x)));
  if (list.length === 0) throw new AppError("Select at least one contact.", 400);
  const res = await ContactBook.deleteMany({ _id: { $in: list } });
  return { deleted: res.deletedCount || 0 };
};

const exportContacts = async (query, res) => {
  const rows = await ContactBook.find(buildFilter(query)).sort({ createdAt: 1, _id: 1 }).lean();

  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Let's Run";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Contact Book");
  sheet.columns = [
    { header: "No.", key: "no", width: 6 },
    { header: "Name", key: "name", width: 32 },
    { header: "Mobile", key: "mobile", width: 16 },
    { header: "Email", key: "email", width: 30 },
    { header: "Runs Registered", key: "count", width: 16 },
    { header: "First Registered", key: "first", width: 22 },
    { header: "Last Registered", key: "last", width: 22 },
  ];
  sheet.getRow(1).font = { bold: true };

  const fmt = (d) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "-");
  rows.forEach((r, i) =>
    sheet.addRow({
      no: i + 1,
      name: r.name,
      mobile: r.mobile,
      email: r.email || "-",
      count: r.registrationCount || 0,
      first: fmt(r.firstRegisteredAt),
      last: fmt(r.lastRegisteredAt),
    })
  );

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="Contact_Book.xlsx"');
  await workbook.xlsx.write(res);
  res.end();
};

// One-time (npm run contactbook:backfill): everybody who is already registered.
// Oldest first, so the oldest name is the base and later names get merged in.
// Safe to run again: it only adds people / names that are missing and does not
// count a registration twice.
const backfillFromRegistrations = async () => {
  const RunRegistration = require("../models/runRegistration.model");
  const cursor = RunRegistration.find({ status: "registered" }).sort({ registeredAt: 1, createdAt: 1 }).cursor();

  let created = 0;
  let merged = 0;
  let skipped = 0;
  for await (const run of cursor) {
    // The counter is rebuilt below, so it is not increased here.
    const r = await upsertOne({
      name: run.name,
      mobile: run.mobileNumber,
      email: run.email,
      registeredAt: run.registeredAt || run.createdAt,
      countIt: false,
    });
    if (r.created) created += 1;
    else if (r.merged) merged += 1;
    else skipped += 1;
  }

  // Number of runs per person = registered rows with that number.
  const counts = await RunRegistration.aggregate([
    { $match: { status: "registered" } },
    { $group: { _id: "$mobileNumber", n: { $sum: 1 } } },
  ]);
  for (const c of counts) {
    const local = toLocal(c._id);
    if (local) await ContactBook.updateOne({ mobile: local }, { $set: { registrationCount: c.n } });
  }

  return { created, merged, skipped };
};

module.exports = {
  syncRegistration,
  listContacts,
  updateContact,
  deleteContacts,
  exportContacts,
  backfillFromRegistrations,
};
