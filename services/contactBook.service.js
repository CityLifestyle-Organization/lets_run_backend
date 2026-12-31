// services/contactBook.service.js
//
// Contact Book of Let's Run (own database, collection "contactbooks"). Same
// fields as the Contact Book of City Lifestyle, and it shows ALL THREE apps:
//
//   tag "lr"   = Let's Run          (registrations, manual add, import)
//   tag "cl"   = City Lifestyle     (copied in by syncFromSystem)
//   tag "cafe" = Cafe Launching     (copied in by syncFromSystem)
//
// One row per mobile number. The SAME number in two apps = one row with both tags;
// names are merged (utils/mergeNames.js) and empty fields are filled.
//
//   syncRegistration()        - a person REGISTERS for Let's Run (never throws)
//   syncFromSystem("cl"|"cafe") / syncAll() - copy the other apps' contacts in
//   importContacts()          - Excel / CSV import, tag decides where it is saved
//   listContacts / createContact / updateContact / deleteContacts / exportContacts
//   backfillFromRegistrations() - one-time: everybody who already registered
const mongoose = require("mongoose");
const ContactBook = require("../models/contactBook.model");
const ContactBookMeta = require("../models/contactBookMeta.model");
const AppError = require("../utils/AppError");
const { getEventTags, withEventTag, attachEventTags } = require("./eventTag.service");
const uploadImage = require("../utils/localUpload.util");
const deleteImage = require("../utils/deleteLocalFile");
const { normalizeMobileNumber } = require("../utils/normalizeMobileNumber");
const { mergeNames } = require("../utils/mergeNames");
const { toReferenceList } = require("../utils/splitReferences");
const { normalizeInstagramId, isValidInstagramId, parseInstagramLink } = require("../utils/normalizeInstagramId");
const { getConnection, isConfigured } = require("../config/remoteDbs");
// Member / BlockedPerson models of City Lifestyle AND Cafe Launching (same shape;
// the models are created on whichever connection is passed).
const { getCityLifestyleModels } = require("../models/cityLifestyleMember.model");

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IMAGE_FOLDER = "event-management/contacts";
const TAG_CL = "cl";
const TAG_LR = "lr";
const TAG_CAFE = "cafe";
const TAG_CREATOR = "creator";
const TAG_SPARKLE = "sparkle";
// cl = Parv, creator = City Lifestyle, lr = Let's Run, cafe = Achieve, sparkle = Sparkle
const ALL_TAGS = [TAG_LR, TAG_CL, TAG_CREATOR, TAG_CAFE, TAG_SPARKLE];
const OTHER_TAGS = [TAG_CL, TAG_CREATOR, TAG_CAFE, TAG_SPARKLE];
const TAG_LABEL = {
  [TAG_CL]: "Parv",
  [TAG_CREATOR]: "City Lifestyle",
  [TAG_LR]: "Let's Run",
  [TAG_CAFE]: "Achieve",
  [TAG_SPARKLE]: "Sparkle",
};
const ENV_NAME = {
  [TAG_CL]: "PARV_MONGO_URI",
  [TAG_CREATOR]: "CITY_LIFESTYLE_MONGO_URI",
  [TAG_CAFE]: "CAFE_LAUNCHING_MONGO_URI",
  [TAG_SPARKLE]: "SPARKLE_MONGO_URI",
};
const notConnectedMessage = (tag) =>
  `${TAG_LABEL[tag]} database is not connected. Add ${ENV_NAME[tag]} to the Let's Run .env and restart the server.`;
const idField = (tag) => `${tag}MemberId`;
const stampField = (tag) => `${tag}SyncStamp`;

const text = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const escapeRegex = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toLocal = (value) => (normalizeMobileNumber(value) || "").slice(2);
const sameText = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();
const isTrue = (v) => v === true || v === "true";
const firstFile = (files, field) => (files && files[field] && files[field][0] ? files[field][0] : null);
const normalizeStatus = (v) => (text(v).toLowerCase() === "inactive" ? "Inactive" : "Active");
const normalizeTag = (v) => {
  const t = text(v).toLowerCase();
  if (["cl", "parv"].includes(t)) return TAG_CL;
  if (["creator", "city lifestyle", "citylifestyle", "city_lifestyle"].includes(t)) return TAG_CREATOR;
  if (["cafe", "achieve", "cafe launching", "cafelaunching", "cafe_launching", "cafe launch"].includes(t)) return TAG_CAFE;
  return TAG_LR;
};

const uploadOne = async (file) => {
  if (!file) return null;
  const result = await uploadImage(file, IMAGE_FOLDER, "image");
  return { url: result.url, publicId: result.public_id };
};

// Best-effort: a missing file must never fail a save / delete.
const removeFiles = async (ids = []) => {
  for (const id of ids) {
    if (!id) continue;
    try {
      await deleteImage(id);
    } catch (error) {
      console.error("Could not delete contact photo:", error.message);
    }
  }
};

const serialize = (doc) => {
  const o = typeof doc.toObject === "function" ? doc.toObject() : doc;
  return {
    _id: o._id,
    name: o.name,
    mobile: o.mobile,
    email: o.email || "",
    profession: o.profession || "",
    companyName: o.companyName || "",
    area: o.area || "",
    city: o.city || "",
    state: o.state || "",
    designation: o.designation || "",
    address: o.address || "",
    instagramId: o.instagramId || "",
    relationship: o.relationship || "Single",
    spouseName: o.spouseName || "",
    spouseMobile: o.spouseMobile || "",
    spouseInstagramId: o.spouseInstagramId || "",
    spouseProfession: o.spouseProfession || "",
    profileImage: o.profileImage || "",
    spouseProfileImage: o.spouseProfileImage || "",
    references: o.references || [],
    tags: o.tags || [],
    sourceNote: o.sourceNote || "",
    remark: o.remark || "",
    memberStatus: o.memberStatus || "Active",
    namesSeen: o.namesSeen || [],
    registrationCount: o.registrationCount || 0,
    firstRegisteredAt: o.firstRegisteredAt,
    lastRegisteredAt: o.lastRegisteredAt,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
};

/* =========================================================
   MERGE CORE (shared by registration, import, City Lifestyle sync)
   ========================================================= */

// Fields that are only FILLED when empty - an existing value is never overwritten.
const FILL_FIELDS = [
  "email", "profession", "companyName", "area", "city", "state", "designation", "address",
  "instagramId", "spouseName", "spouseMobile", "spouseInstagramId", "spouseProfession",
  "profileImage", "spouseProfileImage", "sourceNote", "remark",
];

// `inc` = incoming data (already cleaned). Returns what to save:
//   { insert: {...} }                      number is new
//   { update: { set, incCount } }          number exists: merge into it
//   null                                   nothing to change
// opts: { tag, registration, countIt, when, memberId, stamp }
const planMerge = (existing, inc, opts = {}) => {
  const { tag, registration = false, countIt = true, when = new Date(), stamp = "" } = opts;
  const memberId = opts.memberId ?? opts.clMemberId ?? "";

  if (!existing) {
    return {
      insert: {
        name: inc.name,
        mobile: inc.mobile,
        email: inc.email || "",
        profession: inc.profession || "",
        companyName: inc.companyName || "",
        area: inc.area || "",
        city: inc.city || "",
        state: inc.state || "",
        designation: inc.designation || "",
        address: inc.address || "",
        instagramId: inc.instagramId || "",
        relationship: inc.relationship === "Couple" ? "Couple" : "Single",
        spouseName: inc.spouseName || "",
        spouseMobile: inc.spouseMobile || "",
        spouseInstagramId: inc.spouseInstagramId || "",
        spouseProfession: inc.spouseProfession || "",
        profileImage: inc.profileImage || "",
        spouseProfileImage: inc.spouseProfileImage || "",
        references: inc.references || [],
        sourceNote: inc.sourceNote || "",
        remark: inc.remark || "",
        memberStatus: inc.memberStatus === "Inactive" ? "Inactive" : "Active",
        tags: [tag],
        ...(tag !== TAG_LR
          ? { [idField(tag)]: String(memberId || ""), [stampField(tag)]: stamp }
          : {}),
        namesSeen: [inc.name],
        registrationCount: registration && countIt ? 1 : 0,
        firstRegisteredAt: registration ? when : null,
        lastRegisteredAt: registration ? when : null,
      },
    };
  }

  const set = {};
  const merged = mergeNames(existing.name, inc.name);
  if (merged && merged !== existing.name) set.name = merged;

  FILL_FIELDS.forEach((f) => {
    if (inc[f] && !text(existing[f])) set[f] = inc[f];
  });
  if (inc.relationship === "Couple" && existing.relationship !== "Couple") set.relationship = "Couple";

  const refs = toReferenceList([...(existing.references || []), ...(inc.references || [])]);
  if (refs.length !== (existing.references || []).length) set.references = refs;

  if (!(existing.namesSeen || []).some((n) => sameText(n, inc.name))) {
    set.namesSeen = [...(existing.namesSeen || []), inc.name];
  }

  const tags = existing.tags || [];
  if (!tags.includes(tag)) set.tags = [...tags, tag];
  if (tag !== TAG_LR) {
    if (memberId && !existing[idField(tag)]) set[idField(tag)] = String(memberId);
    if (stamp) set[stampField(tag)] = stamp;
  }

  let incCount = 0;
  if (registration) {
    if (!existing.firstRegisteredAt || when < existing.firstRegisteredAt) set.firstRegisteredAt = when;
    if (!existing.lastRegisteredAt || when > existing.lastRegisteredAt) set.lastRegisteredAt = when;
    if (countIt) incCount = 1;
  }

  if (Object.keys(set).length === 0 && !incCount) return null;
  return { update: { set, incCount } };
};

const updateOpFor = (id, plan) => {
  const op = { $set: plan.update.set };
  if (plan.update.incCount) op.$inc = { registrationCount: plan.update.incCount };
  return { updateOne: { filter: { _id: id }, update: op } };
};

// Save ONE incoming contact: new row, or merge into the row of the same number.
const upsertOne = async (inc, opts) => {
  let existing = await ContactBook.findOne({ mobile: inc.mobile }).lean();
  let plan = planMerge(existing, inc, opts);

  if (plan?.insert) {
    try {
      await ContactBook.create(plan.insert);
      return { created: true };
    } catch (error) {
      if (error.code !== 11000) throw error;
      // saved by another request a moment ago -> merge into that row
      existing = await ContactBook.findOne({ mobile: inc.mobile }).lean();
      if (!existing) throw error;
      plan = planMerge(existing, inc, opts);
    }
  }

  if (!plan) return { unchanged: true };
  const op = updateOpFor(existing._id, plan).updateOne;
  await ContactBook.updateOne(op.filter, op.update);
  return { merged: true };
};

/* =========================================================
   REGISTRATION  ->  CONTACT BOOK  (tag "lr")
   ========================================================= */

// { name, mobile, email, registeredAt?, countIt? }
const upsertRegistration = async ({ name, mobile, email, registeredAt, countIt = true }) => {
  const local = toLocal(mobile);
  const cleanName = text(name);
  if (!local || !cleanName) return { skipped: true };

  const cleanEmail = String(email || "").trim().toLowerCase();
  return upsertOne(
    { name: cleanName, mobile: local, email: EMAIL_RX.test(cleanEmail) ? cleanEmail : "" },
    { tag: TAG_LR, registration: true, countIt, when: registeredAt ? new Date(registeredAt) : new Date() }
  );
};

// Never throws: a Contact Book problem must never break a registration.
const syncRegistration = async (data = {}) => {
  try {
    return await upsertRegistration(data);
  } catch (error) {
    console.error("[contact-book] sync failed:", error.message);
    return { error: error.message };
  }
};

/* =========================================================
   CITY LIFESTYLE / CAFE LAUNCHING  ->  LET'S RUN CONTACT BOOK  (tag "cl" / "cafe")
   ========================================================= */

const getMeta = async (key) => (await ContactBookMeta.findOne({ key }).lean())?.value ?? null;
const setMeta = (key, value) => ContactBookMeta.updateOne({ key }, { $set: { value } }, { upsert: true });
const metaKey = (tag) => (tag === TAG_CL ? "lastClSyncAt" : `lastSyncAt_${tag}`);
const fullMetaKey = (tag) => `lastFullSyncAt_${tag}`;
const FULL_EVERY_MS = 10 * 60 * 1000;
const FRESH_EVERY_MS = 2 * 60 * 1000;

const fromMember = (m) => ({
  name: text(m.name),
  mobile: text(m.mobile),
  email: text(m.email).toLowerCase(),
  profession: text(m.profession),
  companyName: text(m.companyName),
  area: text(m.area),
  city: text(m.city),
  state: text(m.state),
  designation: text(m.designation),
  address: text(m.address),
  instagramId: text(m.instagramId),
  relationship: m.relationship === "Couple" ? "Couple" : "Single",
  spouseName: text(m.spouseName),
  spouseMobile: text(m.spouseMobile),
  spouseInstagramId: text(m.spouseInstagramId),
  spouseProfession: text(m.spouseProfession),
  profileImage: text(m.profileImage),
  spouseProfileImage: text(m.spouseProfileImage),
  references: Array.isArray(m.references) ? m.references.map(text).filter(Boolean) : [],
  sourceNote: text(m.source),
  remark: text(m.remark),
  memberStatus: normalizeStatus(m.memberStatus),
});

// Sparkle saves the photo as a relative path. SPARKLE_PUBLIC_URL (e.g.
// https://api.sparkle-domain.com) makes it a full address other apps can open.
const sparkleImage = (v) => {
  const s = text(v);
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  const base = String(process.env.SPARKLE_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  return base ? `${base}${s.startsWith("/") ? "" : "/"}${s}` : "";
};

// Sparkle entry (collection sparkle_entries) -> same shape as a Member.
const fromSparkle = (e) =>
  fromMember({
    name: e.fullName,
    mobile: e.whatsappNumber,
    email: e.email,
    profession: e.companyCategory,
    companyName: e.companyName,
    area: e.area,
    designation: e.designation,
    address: e.address,
    instagramId: e.instagramId,
    profileImage: sparkleImage(e.profileImage),
    references: e.references,
    memberStatus: "Active",
  });

const syncRunning = {};

// tag = "cl" | "cafe".
// full = true  -> every contact of that app, and a contact that is no longer
//                 there loses its tag.
// full = false -> only contacts changed since the last sync (fast).
// Existing Let's Run values are NEVER overwritten: only empty fields are filled.
const syncFromSystem = (tag, { full = false } = {}) => {
  if (!OTHER_TAGS.includes(tag) || !isConfigured(tag)) return Promise.resolve({ skipped: "not-configured" });
  if (syncRunning[tag]) return syncRunning[tag];

  syncRunning[tag] = (async () => {
    const started = new Date();
    const stamp = String(started.getTime());
    const since = full ? null : await getMeta(metaKey(tag));

    const connection = await getConnection(tag);
    const isSparkle = tag === TAG_SPARKLE;
    const { Member } = getCityLifestyleModels(connection);
    // Sparkle keeps its contacts in "sparkle_entries" (only the ones marked Fit).
    const Source = isSparkle
      ? connection.models.SparkleRead ||
        connection.model("SparkleRead", new mongoose.Schema({}, { strict: false, autoIndex: false }), "sparkle_entries")
      : Member;

    // Only the contacts that BELONG to that app (a member that was copied FROM
    // another app has that app's tag in `sources` and is not copied again).
    // No `sources` = that app's own contact.
    const query = isSparkle
      ? { status: "fit", isDeleted: { $ne: true } }
      : {
          mobileStatus: "valid",
          $or: [{ sources: tag }, { sources: { $exists: false } }],
        };
    if (since) query.updatedAt = { $gt: new Date(since) };

    let created = 0;
    let merged = 0;
    let batch = [];

    const flush = async () => {
      if (batch.length === 0) return;
      const rows = batch;
      batch = [];

      const mobiles = rows.map((r) => r.inc.mobile);
      const existingList = await ContactBook.find({ mobile: { $in: mobiles } }).lean();
      const byMobile = new Map(existingList.map((d) => [d.mobile, d]));

      const ops = [];
      for (const { inc, id } of rows) {
        const existing = byMobile.get(inc.mobile) || null;
        const plan = planMerge(existing, inc, { tag, memberId: id, stamp });
        if (!plan) continue;
        if (plan.insert) {
          ops.push({ insertOne: { document: plan.insert } });
          created += 1;
        } else {
          ops.push(updateOpFor(existing._id, plan));
          merged += 1;
        }
      }
      if (ops.length) await ContactBook.bulkWrite(ops, { ordered: false });
    };

    for await (const m of Source.find(query).lean().cursor()) {
      const inc = isSparkle ? fromSparkle(m) : fromMember(m);
      const local = toLocal(inc.mobile);
      if (!local || !inc.name) continue;
      inc.mobile = local;
      if (inc.spouseMobile) inc.spouseMobile = toLocal(inc.spouseMobile) || "";
      batch.push({ inc, id: String(m._id) });
      if (batch.length >= 500) await flush();
    }
    await flush();

    let detached = 0;
    if (full) {
      // No longer in that app -> drop the tag; a row with no tag is removed.
      const pulled = await ContactBook.updateMany(
        { tags: tag, [stampField(tag)]: { $ne: stamp } },
        { $pull: { tags: tag }, $set: { [idField(tag)]: "", [stampField(tag)]: "" } }
      );
      detached = pulled.modifiedCount || 0;
      await ContactBook.deleteMany({ tags: { $size: 0 } });
      await setMeta(fullMetaKey(tag), started);
    }

    await setMeta(metaKey(tag), started);
    return { created, merged, detached, full };
  })()
    .catch((error) => {
      console.error(`[contact-book] ${TAG_LABEL[tag]} sync failed:`, error.message);
      throw error;
    })
    .finally(() => {
      syncRunning[tag] = null;
    });

  return syncRunning[tag];
};

// Kept for old callers.
const syncFromCityLifestyle = (opts) => syncFromSystem(TAG_CL, opts);

// City Lifestyle AND Cafe Launching, one after the other.
// -> { cl: {created,merged,detached}|{skipped}|{error}, cafe: {...} }
const syncAll = async ({ full = true } = {}) => {
  const out = {};
  for (const tag of OTHER_TAGS) {
    try {
      out[tag] = await syncFromSystem(tag, { full });
    } catch (error) {
      out[tag] = { error: error.message };
    }
  }
  return out;
};

// Called on every list: first time = wait for the copy, later = refresh in the background.
const ensureFresh = async () => {
  for (const tag of OTHER_TAGS) {
    if (!isConfigured(tag)) continue;
    try {
      const last = await getMeta(metaKey(tag));
      if (!last) {
        await syncFromSystem(tag, { full: true });
        continue;
      }
      if (Date.now() - new Date(last).getTime() <= FRESH_EVERY_MS) continue;
      const lastFull = await getMeta(fullMetaKey(tag));
      const needFull = !lastFull || Date.now() - new Date(lastFull).getTime() > FULL_EVERY_MS;
      syncFromSystem(tag, { full: needFull }).catch(() => {});
    } catch (error) {
      console.error(`[contact-book] ${TAG_LABEL[tag]} refresh skipped:`, error.message);
    }
  }
};

const connectedSystems = () => ({
  [TAG_LR]: true,
  [TAG_CL]: isConfigured(TAG_CL),
  [TAG_CREATOR]: isConfigured(TAG_CREATOR),
  [TAG_CAFE]: isConfigured(TAG_CAFE),
  [TAG_SPARKLE]: isConfigured(TAG_SPARKLE),
});

// Save a contact in the Contact Book (members) of City Lifestyle or Cafe Launching.
// Same number already there -> merged (names joined, empty fields filled, its tag
// added), never a second row. Returns { id, created } or { blocked: true }.
const writeToSystem = async (tag, inc, adminId = null) => {
  if (tag === TAG_SPARKLE) throw new AppError("Contacts cannot be added to Sparkle from here.", 400);
  if (!OTHER_TAGS.includes(tag) || !isConfigured(tag)) throw new AppError(notConnectedMessage(tag), 400);
  const connection = await getConnection(tag);
  const { Member, BlockedPerson } = getCityLifestyleModels(connection);

  if (await BlockedPerson.exists({ mobileNumber: `91${inc.mobile}` })) return { blocked: true };

  let member = await Member.findOne({ mobile: inc.mobile, mobileStatus: "valid" });

  if (!member) {
    try {
      const doc = await Member.create({
        name: inc.name,
        mobile: inc.mobile,
        email: inc.email || "",
        profession: inc.profession || "",
        companyName: inc.companyName || "",
        area: inc.area || "",
        city: inc.city || "",
        state: inc.state || "",
        designation: inc.designation || "",
        address: inc.address || "",
        instagramId: inc.instagramId || "",
        relationship: inc.relationship === "Couple" ? "Couple" : "Single",
        spouseName: inc.spouseName || "",
        spouseMobile: inc.spouseMobile || "",
        spouseInstagramId: inc.spouseInstagramId || "",
        spouseProfession: inc.spouseProfession || "",
        profileImage: inc.profileImage || "",
        spouseProfileImage: inc.spouseProfileImage || "",
        references: inc.references || [],
        source: inc.sourceNote || "",
        remark: inc.remark || "",
        memberStatus: inc.memberStatus === "Inactive" ? "Inactive" : "Active",
        sources: [tag],
        createdBy: adminId || null,
      });
      return { id: String(doc._id), created: true };
    } catch (error) {
      if (error.code !== 11000) throw error;
      member = await Member.findOne({ mobile: inc.mobile, mobileStatus: "valid" });
      if (!member) throw error;
    }
  }

  const set = {};
  const merged = mergeNames(member.name, inc.name);
  if (merged && merged !== member.name) set.name = merged;
  [
    ["email", "email"], ["profession", "profession"], ["companyName", "companyName"], ["area", "area"],
    ["city", "city"], ["state", "state"], ["designation", "designation"], ["address", "address"],
    ["instagramId", "instagramId"], ["spouseName", "spouseName"], ["spouseMobile", "spouseMobile"],
    ["spouseInstagramId", "spouseInstagramId"], ["spouseProfession", "spouseProfession"],
    ["sourceNote", "source"], ["remark", "remark"],
  ].forEach(([from, to]) => {
    if (inc[from] && !text(member[to])) set[to] = inc[from];
  });
  if (inc.relationship === "Couple" && member.relationship !== "Couple") set.relationship = "Couple";
  const refs = toReferenceList([...(member.references || []), ...(inc.references || [])]);
  if (refs.length !== (member.references || []).length) set.references = refs;

  // A contact of another app only gets this app's tag too (no tag = its own contact).
  if (member.sources && member.sources.length && !member.sources.includes(tag)) {
    set.sources = [...member.sources, tag];
  }

  if (Object.keys(set).length) await Member.updateOne({ _id: member._id }, { $set: set });
  return { id: String(member._id), created: false };
};

/* =========================================================
   FORM FIELDS (add / edit by an admin)
   ========================================================= */

// Strict reader: only the keys present in `body` are returned, so a partial
// update never wipes other fields. Throws a clear message for a bad value.
const readExtraFields = (body = {}, current = {}) => {
  const out = {};

  ["designation", "address", "spouseName", "spouseProfession"].forEach((f) => {
    if (body[f] !== undefined) out[f] = text(body[f]);
  });

  const instagram = (field, label) => {
    if (body[field] === undefined) return;
    const raw = text(body[field]);
    if (!raw) {
      out[field] = "";
      return;
    }
    const id =
      parseInstagramLink(raw) || (isValidInstagramId(normalizeInstagramId(raw)) ? normalizeInstagramId(raw) : null);
    if (!id) throw new AppError(`${label}: please enter a valid Instagram profile link`, 400);
    out[field] = id;
  };
  instagram("instagramId", "Instagram Link");
  instagram("spouseInstagramId", "Spouse Instagram Link");

  if (body.relationship !== undefined) {
    out.relationship = text(body.relationship).toLowerCase() === "couple" ? "Couple" : "Single";
  }

  if (body.spouseMobile !== undefined) {
    const raw = text(body.spouseMobile);
    if (!raw) out.spouseMobile = "";
    else {
      const local = toLocal(raw);
      if (!local) throw new AppError("Spouse Mobile Number must be a valid 10-digit number", 400);
      out.spouseMobile = local;
    }
  }

  // Single = no spouse details.
  const relationship = out.relationship || current.relationship || "Single";
  if (relationship !== "Couple") {
    out.spouseName = "";
    out.spouseMobile = "";
    out.spouseInstagramId = "";
    out.spouseProfession = "";
  }
  return out;
};

const TEXT_FIELDS = ["email", "profession", "companyName", "area", "city", "state", "sourceNote", "remark"];

const checkEmail = (value) => {
  const email = text(value);
  if (email && !EMAIL_RX.test(email)) throw new AppError("Invalid email address", 400);
  return email.toLowerCase();
};

// body.tag = "lr" | "cl" | "cafe"  (default "lr"). "cl" / "cafe" is ALSO saved in that app.
const createContact = async (body = {}, adminId = null, files = null) => {
  const name = text(body.name);
  if (!name) throw new AppError("Full Name is required", 400);

  const mobile = toLocal(body.mobile);
  if (!mobile) throw new AppError("WhatsApp Number must be a valid 10-digit number", 400);

  const tag = normalizeTag(body.tag);
  if (tag !== TAG_LR && !isConfigured(tag)) throw new AppError(notConnectedMessage(tag), 400);

  const clash = await ContactBook.findOne({ mobile }).select("name tags").lean();
  if (clash) {
    const where = (clash.tags || []).map((t) => TAG_LABEL[t]).join(" + ");
    throw new AppError(`This WhatsApp number already belongs to ${clash.name}${where ? ` (${where})` : ""}`, 409);
  }

  const email = checkEmail(body.email);
  const references = toReferenceList(body.references, { splitLists: true });
  const extra = readExtraFields(body);
  const isCouple = extra.relationship === "Couple";

  const uploaded = [];
  const photos = {};
  try {
    const profile = await uploadOne(firstFile(files, "profileImage"));
    if (profile) {
      uploaded.push(profile.publicId);
      photos.profileImage = profile.url;
      photos.profileImagePublicId = profile.publicId;
    }
    if (isCouple) {
      const spouse = await uploadOne(firstFile(files, "spouseProfileImage"));
      if (spouse) {
        uploaded.push(spouse.publicId);
        photos.spouseProfileImage = spouse.url;
        photos.spouseProfileImagePublicId = spouse.publicId;
      }
    }

    const data = {
      name,
      mobile,
      email,
      profession: text(body.profession),
      companyName: text(body.companyName),
      area: text(body.area),
      city: text(body.city),
      state: text(body.state),
      references,
      sourceNote: text(body.sourceNote),
      remark: text(body.remark),
      ...extra,
      ...photos,
      memberStatus: normalizeStatus(body.memberStatus),
      tags: [tag],
      namesSeen: [name],
      createdBy: adminId || null,
    };

    if (tag !== TAG_LR) {
      const written = await writeToSystem(tag, { ...data, source: data.sourceNote, profileImage: photos.profileImage || "", spouseProfileImage: photos.spouseProfileImage || "" }, adminId);
      if (written.blocked) throw new AppError("This number is on the Block List.", 400);
      data[idField(tag)] = written.id;
    }

    const doc = await ContactBook.create(data);
    return serialize(doc);
  } catch (error) {
    await removeFiles(uploaded); // save failed -> no orphan files
    throw error;
  }
};

// Edits change the Let's Run Contact Book (also for contacts that came from
// City Lifestyle - the City Lifestyle copy itself is not touched).
const updateContact = async (id, body = {}, files = null) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new AppError("Invalid Contact ID", 400);
  const doc = await ContactBook.findById(id);
  if (!doc) throw new AppError("Contact not found", 404);

  const name = body.name !== undefined ? text(body.name) : doc.name;
  if (!name) throw new AppError("Full Name is required", 400);

  if (body.mobile !== undefined) {
    const mobile = toLocal(body.mobile);
    if (!mobile) throw new AppError("WhatsApp Number must be a valid 10-digit number", 400);
    if (mobile !== doc.mobile) {
      const clash = await ContactBook.findOne({ mobile, _id: { $ne: doc._id } }).select("name").lean();
      if (clash) throw new AppError(`This WhatsApp number already belongs to ${clash.name}`, 409);
      doc.mobile = mobile;
    }
  }

  if (body.email !== undefined) body.email = checkEmail(body.email);
  TEXT_FIELDS.forEach((f) => {
    if (body[f] !== undefined) doc[f] = text(body[f]);
  });
  Object.assign(doc, readExtraFields(body, doc));

  doc.name = name;
  if (!(doc.namesSeen || []).some((n) => sameText(n, name))) doc.namesSeen = [...(doc.namesSeen || []), name];
  if (body.memberStatus !== undefined) doc.memberStatus = normalizeStatus(body.memberStatus);
  if (body.references !== undefined) doc.references = toReferenceList(body.references, { splitLists: true });

  // Photos: new upload replaces the saved one, "remove" clears it, Single has no spouse photo.
  const isCoupleNow = doc.relationship === "Couple";
  const stale = []; // old files are deleted only AFTER the save worked
  const uploaded = [];
  try {
    const profile = await uploadOne(firstFile(files, "profileImage"));
    if (profile) {
      uploaded.push(profile.publicId);
      stale.push(doc.profileImagePublicId);
      doc.profileImage = profile.url;
      doc.profileImagePublicId = profile.publicId;
    } else if (isTrue(body.removeProfileImage) && doc.profileImage) {
      stale.push(doc.profileImagePublicId);
      doc.profileImage = "";
      doc.profileImagePublicId = "";
    }

    if (!isCoupleNow) {
      if (doc.spouseProfileImage) {
        stale.push(doc.spouseProfileImagePublicId);
        doc.spouseProfileImage = "";
        doc.spouseProfileImagePublicId = "";
      }
    } else {
      const spouse = await uploadOne(firstFile(files, "spouseProfileImage"));
      if (spouse) {
        uploaded.push(spouse.publicId);
        stale.push(doc.spouseProfileImagePublicId);
        doc.spouseProfileImage = spouse.url;
        doc.spouseProfileImagePublicId = spouse.publicId;
      } else if (isTrue(body.removeSpouseProfileImage) && doc.spouseProfileImage) {
        stale.push(doc.spouseProfileImagePublicId);
        doc.spouseProfileImage = "";
        doc.spouseProfileImagePublicId = "";
      }
    }

    await doc.save();
  } catch (error) {
    await removeFiles(uploaded);
    throw error;
  }

  await removeFiles(stale);
  return serialize(doc);
};

// Let's Run-only contact              -> deleted.
// Let's Run + another app             -> only the "Let's Run" tag is removed (stays as that app's contact).
// Contact of another app only         -> not deleted here (delete it in that app).
const deleteContacts = async (ids) => {
  const list = (Array.isArray(ids) ? ids : []).filter((x) => /^[a-f0-9]{24}$/i.test(String(x)));
  if (list.length === 0) throw new AppError("Select at least one contact.", 400);

  const docs = await ContactBook.find({ _id: { $in: list } })
    .select("tags profileImagePublicId spouseProfileImagePublicId")
    .lean();

  const hasLr = (d) => (d.tags || []).includes(TAG_LR);
  const toDelete = docs.filter((d) => hasLr(d) && (d.tags || []).length <= 1);
  const toDetach = docs.filter((d) => hasLr(d) && (d.tags || []).length > 1);
  const skipped = docs.length - toDelete.length - toDetach.length;

  if (toDelete.length) {
    await ContactBook.deleteMany({ _id: { $in: toDelete.map((d) => d._id) } });
    await removeFiles(toDelete.flatMap((d) => [d.profileImagePublicId, d.spouseProfileImagePublicId]));
  }
  if (toDetach.length) {
    await ContactBook.updateMany(
      { _id: { $in: toDetach.map((d) => d._id) } },
      { $pull: { tags: TAG_LR }, $set: { registrationCount: 0 } }
    );
  }
  return { deleted: toDelete.length, detached: toDetach.length, skipped };
};

/* =========================================================
   IMPORT (Excel / CSV)   tag "lr" -> Let's Run, "cl" -> City Lifestyle, "cafe" -> Cafe Launching
   ========================================================= */

const HEADER_ALIASES = {
  name: ["name", "fullname", "membername"],
  mobile: ["contact", "contactnumber", "mobile", "mobilenumber", "whatsapp", "whatsappnumber", "phone"],
  email: ["email", "emailid"],
  profession: ["profession", "category", "companycategory"],
  companyName: ["companybrand", "company", "companyname", "brand"],
  area: ["area"],
  city: ["city"],
  state: ["state"],
  reference1: ["reference", "reference1"],
  reference2: ["reference2"],
  reference3: ["reference3"],
  sourceNote: ["source", "sourcenote"],
  remark: ["remark", "remarks"],
  memberStatus: ["status"],
  designation: ["designation", "companydesignation"],
  address: ["address"],
  instagramId: ["instagram", "instagramid", "instagramlink"],
  relationship: ["relationship", "relation"],
  spouseName: ["spousename"],
  spouseMobile: ["spousemobile", "spousenumber", "spousecontact", "spousemobilenumber"],
  spouseInstagramId: ["spouseinstagram", "spouseinstagramid", "spouseinstagramlink"],
  spouseProfession: ["spouseprofession", "spousecategory"],
};

const headerKey = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const cellToText = (value) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value.richText)) return value.richText.map((r) => r.text).join("");
    if (value.text !== undefined) return String(value.text);
    if (value.result !== undefined) return String(value.result);
    return "";
  }
  return String(value);
};

const readWorksheet = async (buffer, fileName = "") => {
  const ExcelJS = require("exceljs");
  const { Readable } = require("stream");
  const workbook = new ExcelJS.Workbook();

  // Import is CSV only (Excel: File -> Save As -> CSV UTF-8).
  if (!String(fileName).toLowerCase().endsWith(".csv")) {
    throw new AppError("Only .csv files can be imported. In Excel use File -> Save As -> CSV (UTF-8).", 400);
  }

  const raw = buffer.toString("utf-8").replace(/^\uFEFF/, "");
  // Excel in some regions saves CSV with ";" (or tab): read it from the header line.
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  for (const ch of raw.split(/\r?\n/, 1)[0] || "") {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const delimiter = best[1] > 0 ? best[0] : ",";

  return workbook.csv.read(Readable.from(raw), { map: (v) => v, parserOptions: { delimiter } });
};

const parseFile = async (buffer, fileName) => {
  const worksheet = await readWorksheet(buffer, fileName);
  if (!worksheet) throw new AppError("The file is empty.", 400);

  const rows = [];
  let columnOf = null;

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells = row.values;

    if (!columnOf) {
      const byHeader = {};
      cells.forEach((cell, idx) => {
        const key = headerKey(cellToText(cell));
        if (key) byHeader[key] = idx;
      });
      columnOf = {};
      Object.entries(HEADER_ALIASES).forEach(([field, aliases]) => {
        const hit = aliases.find((alias) => alias in byHeader);
        if (hit) columnOf[field] = byHeader[hit];
      });
      return;
    }

    const data = {};
    Object.keys(HEADER_ALIASES).forEach((field) => {
      const idx = columnOf[field];
      data[field] = idx ? cellToText(cells[idx]).replace(/\s+/g, " ").trim() : "";
    });
    if (Object.values(data).every((v) => !v)) return;
    rows.push({ rowNumber, data });
  });

  if (!columnOf) throw new AppError("The file is empty or has no header row.", 400);
  const missing = ["name", "mobile"].filter((f) => !columnOf[f]);
  if (missing.length) {
    throw new AppError(
      `Missing required column(s): ${missing.map((f) => (f === "mobile" ? "Contact (mobile number)" : "Name")).join(", ")}`,
      400
    );
  }
  if (rows.length === 0) throw new AppError("The file has no data rows.", 400);
  return rows;
};

// Lenient reader for one file row (bad optional values are dropped, not fatal).
const incomingFromRow = (data) => {
  const insta = (v) => {
    const id = parseInstagramLink(text(v)) || normalizeInstagramId(v);
    return id && isValidInstagramId(id) ? id : "";
  };
  const email = text(data.email).toLowerCase();
  const isCouple =
    text(data.relationship).toLowerCase() === "couple" ||
    (!text(data.relationship) && Boolean(text(data.spouseName) || text(data.spouseMobile)));

  return {
    name: text(data.name),
    mobile: toLocal(data.mobile),
    email: EMAIL_RX.test(email) ? email : "",
    profession: text(data.profession),
    companyName: text(data.companyName),
    area: text(data.area),
    city: text(data.city),
    state: text(data.state),
    designation: text(data.designation),
    address: text(data.address),
    instagramId: insta(data.instagramId),
    relationship: isCouple ? "Couple" : "Single",
    spouseName: isCouple ? text(data.spouseName) : "",
    spouseMobile: isCouple ? toLocal(data.spouseMobile) : "",
    spouseInstagramId: isCouple ? insta(data.spouseInstagramId) : "",
    spouseProfession: isCouple ? text(data.spouseProfession) : "",
    references: toReferenceList([data.reference1, data.reference2, data.reference3].filter(Boolean)),
    sourceNote: text(data.sourceNote),
    remark: text(data.remark),
    memberStatus: normalizeStatus(data.memberStatus),
  };
};

const MAX_PROBLEM_ROWS = 300;

// tag "cl" / "cafe": saved in that app's Contact Book (and shown here with its tag).
// tag "lr": saved in Let's Run only.
// A number that already exists (under any tag) is NOT added twice: it gets the
// chosen tag too, names are merged and empty fields are filled.
const importContacts = async (buffer, fileName, tagInput, adminId = null) => {
  const tag = normalizeTag(tagInput);
  if (tag !== TAG_LR && !isConfigured(tag)) throw new AppError(notConnectedMessage(tag), 400);

  const rows = await parseFile(buffer, fileName);

  const result = { tag, tagLabel: TAG_LABEL[tag], total: rows.length, added: 0, merged: 0, unchanged: 0, skipped: 0, problems: [] };
  const problem = (row, reason) => {
    result.skipped += 1;
    if (result.problems.length < MAX_PROBLEM_ROWS) {
      result.problems.push({ row: row.rowNumber, name: row.data.name || "", mobile: row.data.mobile || "", reason });
    }
  };

  for (const row of rows) {
    const inc = incomingFromRow(row.data);
    if (!inc.name) {
      problem(row, "Name is missing");
      continue;
    }
    if (!inc.mobile) {
      problem(row, "Mobile number is missing or not a valid 10-digit number");
      continue;
    }

    try {
      let memberId = "";
      if (tag !== TAG_LR) {
        const written = await writeToSystem(tag, { ...inc, source: inc.sourceNote }, adminId);
        if (written.blocked) {
          problem(row, "Number is on the Block List");
          continue;
        }
        memberId = written.id;
      }

      const r = await upsertOne(inc, { tag, memberId, stamp: "" });
      if (r.created) result.added += 1;
      else if (r.merged) result.merged += 1;
      else result.unchanged += 1;
    } catch (error) {
      problem(row, error.message || "Could not save this row");
    }
  }

  return result;
};

/* =========================================================
   LIST / EXPORT
   ========================================================= */

// Every column of the table can be sorted. Default = Full Name A -> Z.
const SORTABLE = [
  "name", "mobile", "email", "instagramId", "tags", "memberStatus", "companyName", "designation",
  "profession", "address", "area", "relationship", "spouseName", "spouseMobile", "spouseInstagramId",
  "spouseProfession", "references", "city", "state", "sourceNote", "remark", "registrationCount",
  "lastRegisteredAt", "createdAt",
];

// Alphabet order that ignores capital / small letters (so "anil" and "Anil" sit together
// and "Zoya" never comes before "amit").
const COLLATION = { locale: "en", strength: 2 };

const buildFilter = (query = {}) => {
  const filter = {};
  const search = text(query.search);
  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    const digits = search.replace(/\D/g, "");
    const or = [
      { name: rx }, { email: rx }, { namesSeen: rx }, { companyName: rx }, { profession: rx },
      { designation: rx }, { address: rx }, { area: rx }, { city: rx }, { state: rx },
      { references: rx }, { spouseName: rx }, { sourceNote: rx }, { remark: rx },
    ];
    if (digits.length >= 3) {
      or.push({ mobile: new RegExp(escapeRegex(digits.slice(-10))) });
      or.push({ spouseMobile: new RegExp(escapeRegex(digits.slice(-10))) });
    }
    filter.$or = or;
  }
  if (query.status === "Active" || query.status === "Inactive") filter.memberStatus = query.status;

  // Company Category / Reference: several can be ticked ("|" joined). A contact
  // matches when it has ANY of the ticked values (case does not matter).
  const exactAny = (raw) =>
    String(raw || "")
      .split("|")
      .map(text)
      .filter(Boolean)
      .map((v) => new RegExp(`^${escapeRegex(v)}$`, "i"));
  const professions = exactAny(query.profession);
  if (professions.length) filter.profession = { $in: professions };
  const refs = exactAny(query.reference);
  if (refs.length) filter.references = { $in: refs };
  // source = "lr" | "cl" | "cafe"  (a contact with two tags shows under both)
  if (ALL_TAGS.includes(query.source)) filter.tags = query.source;
  // Event (edition) tag dropdown.
  if (query.eventTag) filter.mobile = { $in: query.eventTagMobiles || [] };
  return filter;
};

const buildSort = (query = {}) => {
  const field = SORTABLE.includes(query.sortBy) ? query.sortBy : "name";
  // Name sorts A -> Z unless "desc" is asked. Date / number columns keep newest / biggest first by default.
  const defaultDir = ["createdAt", "lastRegisteredAt", "registrationCount"].includes(field) ? -1 : 1;
  const asked = String(query.sortOrder || "").toLowerCase();
  const dir = asked === "asc" ? 1 : asked === "desc" ? -1 : defaultDir;
  // Same value in the same column -> A -> Z by name, then number, so the order never jumps between pages.
  const sort = { [field]: dir };
  if (field !== "name") sort.name = 1;
  if (field !== "mobile") sort.mobile = 1;
  return sort;
};

const listContacts = async (query = {}) => {
  await ensureFresh();

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limitRaw = parseInt(query.limit, 10);
  const all = limitRaw === 0 || limitRaw >= 100000 || String(query.limit).toLowerCase() === "all";
  const limit = all ? 0 : Math.min(Math.max(limitRaw || 10, 1), 500);

  // Tab counts follow the search + status, not the source tab itself.
  const tagged = await withEventTag(query);
  const { source: _ignored, ...countQuery } = tagged;
  const countFilter = buildFilter(countQuery);
  const filter = buildFilter(tagged);

  const [total, allCount, clCount, lrCount, cafeCount, creatorCount, sparkleCount] = await Promise.all([
    ContactBook.countDocuments(filter),
    ContactBook.countDocuments(countFilter),
    ContactBook.countDocuments({ ...countFilter, tags: TAG_CL }),
    ContactBook.countDocuments({ ...countFilter, tags: TAG_LR }),
    ContactBook.countDocuments({ ...countFilter, tags: TAG_CAFE }),
    ContactBook.countDocuments({ ...countFilter, tags: TAG_CREATOR }),
    ContactBook.countDocuments({ ...countFilter, tags: TAG_SPARKLE }),
  ]);

  let cursor = ContactBook.find(filter).sort(buildSort(query)).collation(COLLATION);
  if (limit) cursor = cursor.skip((page - 1) * limit).limit(limit);
  const docs = await cursor;

  const items = docs.map(serialize);
  await attachEventTags(items);

  return {
    items,
    total,
    totalPages: limit ? Math.max(1, Math.ceil(total / limit)) : 1,
    page: limit ? page : 1,
    summary: { all: allCount, cl: clCount, lr: lrCount, cafe: cafeCount, creator: creatorCount, sparkle: sparkleCount },
    connected: connectedSystems(),
    cityLifestyleConnected: isConfigured(TAG_CL),
  };
};

// Options of the Company Category / Reference filters: every value in use.
const getFilterOptions = async () => {
  const [professions, references] = await Promise.all([
    ContactBook.distinct("profession"),
    ContactBook.distinct("references"),
  ]);
  const clean = (list) => {
    const seen = new Map();
    list.map(text).filter(Boolean).forEach((v) => {
      if (!seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
    });
    return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  };
  return { professions: clean(professions), references: clean(references), eventTags: await getEventTags() };
};

// CSV of the current filters (or only the ticked rows). Same order as the screen
// (Full Name A -> Z unless another column is sorted) and "No." counts 1, 2, 3 ...
// Column names are the ones the CSV import reads, so an exported file can be imported again.
const CSV_COLUMNS = [
  ["No.", null],
  ["Full Name", (r) => r.name],
  ["Status", (r) => r.memberStatus || "Active"],
  ["WhatsApp Number", (r) => r.mobile],
  ["Company Name", (r) => r.companyName],
  ["Designation", (r) => r.designation],
  ["Company Category", (r) => r.profession],
  ["Address", (r) => r.address],
  ["Area", (r) => r.area],
  ["Instagram Link", (r) => (r.instagramId ? `https://instagram.com/${r.instagramId}` : "")],
  ["Relationship", (r) => r.relationship || "Single"],
  ["Spouse Name", (r) => r.spouseName],
  ["Spouse Mobile Number", (r) => r.spouseMobile],
  ["Spouse Instagram Link", (r) => (r.spouseInstagramId ? `https://instagram.com/${r.spouseInstagramId}` : "")],
  ["Spouse Category", (r) => r.spouseProfession],
  // "A & B" - the importer splits it into two references again.
  ["Reference", (r) => (r.references || []).join(" & ")],
  ["Email", (r) => r.email],
  ["City", (r) => r.city],
  ["State", (r) => r.state],
  ["Source App", (r) => (r.tags || []).map((t) => TAG_LABEL[t]).join(", ")],
  ["Event Tags", (r) => (r.eventTags || []).join(", ")],
  ["Source Note", (r) => r.sourceNote],
  ["Remark", (r) => r.remark],
  ["Runs Registered", (r) => r.registrationCount || 0],
  ["Last Registered", (r) => (r.lastRegisteredAt ? new Date(r.lastRegisteredAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "")],
];

const csvCell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;

const exportContacts = async (query, res) => {
  const filter = buildFilter(await withEventTag(query));
  const ids = String(query.ids || "").split(",").filter((x) => /^[a-f0-9]{24}$/i.test(x));
  if (ids.length) filter._id = { $in: ids };
  const rows = await ContactBook.find(filter).sort(buildSort(query)).collation(COLLATION).lean();
  await attachEventTags(rows);

  const lines = [CSV_COLUMNS.map(([header]) => csvCell(header)).join(",")];
  rows.forEach((r, i) => {
    lines.push(CSV_COLUMNS.map(([, pick]) => csvCell(pick ? pick(r) : i + 1)).join(","));
  });

  // BOM first, so Excel shows Gujarati / Hindi names correctly.
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="Contact_Book.csv"');
  res.send("\uFEFF" + lines.join("\r\n"));
};

/* =========================================================
   BACKFILL (npm run contactbook:backfill)
   ========================================================= */

// 1) rows saved before tags existed -> tag "lr"
// 2) everybody who already registered (oldest first, so the oldest name is the base)
// 3) the City Lifestyle / Cafe Launching Contact Books (when their MONGO addresses are set)
// Safe to run again: it never counts a registration twice.
const backfillFromRegistrations = async () => {
  await ContactBook.updateMany({ tags: { $exists: false } }, { $set: { tags: [TAG_LR] } });

  const RunRegistration = require("../models/runRegistration.model");
  const cursor = RunRegistration.find({ status: "registered" }).sort({ registeredAt: 1, createdAt: 1 }).cursor();

  let created = 0;
  let merged = 0;
  let skipped = 0;
  for await (const run of cursor) {
    const r = await upsertRegistration({
      name: run.name,
      mobile: run.mobileNumber,
      email: run.email,
      registeredAt: run.registeredAt || run.createdAt,
      countIt: false, // the counter is rebuilt below
    });
    if (r.created) created += 1;
    else if (r.merged) merged += 1;
    else skipped += 1;
  }

  const counts = await RunRegistration.aggregate([
    { $match: { status: "registered" } },
    { $group: { _id: "$mobileNumber", n: { $sum: 1 } } },
  ]);
  for (const c of counts) {
    const local = toLocal(c._id);
    if (local) await ContactBook.updateOne({ mobile: local }, { $set: { registrationCount: c.n } });
  }

  const others = await syncAll({ full: true });

  return { created, merged, skipped, others, cityLifestyle: others[TAG_CL] && !others[TAG_CL].skipped ? others[TAG_CL] : null };
};

module.exports = {
  syncRegistration,
  syncFromCityLifestyle,
  syncFromSystem,
  syncAll,
  connectedSystems,
  importContacts,
  listContacts,
  getFilterOptions,
  createContact,
  updateContact,
  deleteContacts,
  exportContacts,
  backfillFromRegistrations,
};
