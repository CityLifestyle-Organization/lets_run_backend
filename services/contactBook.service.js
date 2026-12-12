// services/contactBook.service.js
//
// Contact Book of Let's Run (own database, collection "contactbooks"). Same
// fields as the Contact Book of City Lifestyle, and it shows BOTH:
//
//   tag "cl" = City Lifestyle Contact Book   (copied in by syncFromCityLifestyle)
//   tag "lr" = Let's Run                     (registrations, manual add, import)
//
// One row per mobile number. The SAME number in both = one row with both tags;
// names are merged (utils/mergeNames.js) and empty fields are filled.
//
//   syncRegistration()        - a person REGISTERS for Let's Run (never throws)
//   syncFromCityLifestyle()   - copy City Lifestyle contacts in
//   importContacts()          - Excel / CSV import, tag decides where it is saved
//   listContacts / createContact / updateContact / deleteContacts / exportContacts
//   backfillFromRegistrations() - one-time: everybody who already registered
const mongoose = require("mongoose");
const ContactBook = require("../models/contactBook.model");
const ContactBookMeta = require("../models/contactBookMeta.model");
const AppError = require("../utils/AppError");
const uploadImage = require("../utils/localUpload.util");
const deleteImage = require("../utils/deleteLocalFile");
const { normalizeMobileNumber } = require("../utils/normalizeMobileNumber");
const { mergeNames } = require("../utils/mergeNames");
const { toReferenceList } = require("../utils/splitReferences");
const { normalizeInstagramId, isValidInstagramId, parseInstagramLink } = require("../utils/normalizeInstagramId");
const { getCityLifestyleConnection, isCityLifestyleConfigured } = require("../config/cityLifestyleDb");
const { getCityLifestyleModels } = require("../models/cityLifestyleMember.model");

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IMAGE_FOLDER = "event-management/contacts";
const TAG_CL = "cl";
const TAG_LR = "lr";
const TAG_LABEL = { [TAG_CL]: "City Lifestyle", [TAG_LR]: "Let's Run" };
const CL_NOT_CONNECTED =
  "City Lifestyle database is not connected. Add CITY_LIFESTYLE_MONGO_URI to the Let's Run .env and restart the server.";

const text = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const escapeRegex = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toLocal = (value) => (normalizeMobileNumber(value) || "").slice(2);
const sameText = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();
const isTrue = (v) => v === true || v === "true";
const firstFile = (files, field) => (files && files[field] && files[field][0] ? files[field][0] : null);
const normalizeStatus = (v) => (text(v).toLowerCase() === "inactive" ? "Inactive" : "Active");
const normalizeTag = (v) => {
  const t = text(v).toLowerCase();
  if (["cl", "city lifestyle", "citylifestyle", "city_lifestyle"].includes(t)) return TAG_CL;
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
// opts: { tag, registration, countIt, when, clMemberId, stamp }
const planMerge = (existing, inc, opts = {}) => {
  const { tag, registration = false, countIt = true, when = new Date(), clMemberId = "", stamp = "" } = opts;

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
        clMemberId: tag === TAG_CL ? String(clMemberId || "") : "",
        clSyncStamp: tag === TAG_CL ? stamp : "",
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
  if (tag === TAG_CL) {
    if (clMemberId && !existing.clMemberId) set.clMemberId = String(clMemberId);
    if (stamp) set.clSyncStamp = stamp;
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
   CITY LIFESTYLE  ->  LET'S RUN CONTACT BOOK  (tag "cl")
   ========================================================= */

const getMeta = async (key) => (await ContactBookMeta.findOne({ key }).lean())?.value ?? null;
const setMeta = (key, value) => ContactBookMeta.updateOne({ key }, { $set: { value } }, { upsert: true });

const fromClMember = (m) => ({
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

let clSyncRunning = null;

// full = true  -> every City Lifestyle contact, and a contact that is no longer
//                 in City Lifestyle loses its "City Lifestyle" tag.
// full = false -> only contacts changed since the last sync (fast).
// Existing Let's Run values are NEVER overwritten: only empty fields are filled.
const syncFromCityLifestyle = ({ full = false } = {}) => {
  if (!isCityLifestyleConfigured()) return Promise.resolve({ skipped: "not-configured" });
  if (clSyncRunning) return clSyncRunning;

  clSyncRunning = (async () => {
    const started = new Date();
    const stamp = String(started.getTime());
    const since = full ? null : await getMeta("lastClSyncAt");

    const connection = await getCityLifestyleConnection();
    const { Member } = getCityLifestyleModels(connection);

    // Only real City Lifestyle contacts (a member that was copied FROM Let's Run
    // has sources ["lr"] and is not copied back). No `sources` = City Lifestyle.
    const query = {
      mobileStatus: "valid",
      $or: [{ sources: "cl" }, { sources: { $exists: false } }],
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
        const plan = planMerge(existing, inc, { tag: TAG_CL, clMemberId: id, stamp });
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

    for await (const m of Member.find(query).lean().cursor()) {
      const inc = fromClMember(m);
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
      // No longer in City Lifestyle -> drop the tag; a row with no tag is removed.
      const pulled = await ContactBook.updateMany(
        { tags: TAG_CL, clSyncStamp: { $ne: stamp } },
        { $pull: { tags: TAG_CL }, $set: { clMemberId: "", clSyncStamp: "" } }
      );
      detached = pulled.modifiedCount || 0;
      await ContactBook.deleteMany({ tags: { $size: 0 } });
    }

    await setMeta("lastClSyncAt", started);
    return { created, merged, detached, full };
  })()
    .catch((error) => {
      console.error("[contact-book] City Lifestyle sync failed:", error.message);
      throw error;
    })
    .finally(() => {
      clSyncRunning = null;
    });

  return clSyncRunning;
};

// Called on every list: first time = wait for the copy, later = refresh in the background.
const ensureCityLifestyleFresh = async () => {
  if (!isCityLifestyleConfigured()) return;
  try {
    const last = await getMeta("lastClSyncAt");
    if (!last) {
      await syncFromCityLifestyle({ full: true });
    } else if (Date.now() - new Date(last).getTime() > 2 * 60 * 1000) {
      syncFromCityLifestyle({ full: false }).catch(() => {});
    }
  } catch (error) {
    console.error("[contact-book] City Lifestyle refresh skipped:", error.message);
  }
};

// Save a contact in the City Lifestyle Contact Book (members). Same number
// already there -> merged (names joined, empty fields filled), never a second row.
// Returns { id, created } or { blocked: true }.
const writeToCityLifestyle = async (inc, adminId = null) => {
  if (!isCityLifestyleConfigured()) throw new AppError(CL_NOT_CONNECTED, 400);
  const connection = await getCityLifestyleConnection();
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

// body.tag = "cl" | "lr"  (default "lr"). "cl" is ALSO saved in City Lifestyle.
const createContact = async (body = {}, adminId = null, files = null) => {
  const name = text(body.name);
  if (!name) throw new AppError("Full Name is required", 400);

  const mobile = toLocal(body.mobile);
  if (!mobile) throw new AppError("WhatsApp Number must be a valid 10-digit number", 400);

  const tag = normalizeTag(body.tag);
  if (tag === TAG_CL && !isCityLifestyleConfigured()) throw new AppError(CL_NOT_CONNECTED, 400);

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

    if (tag === TAG_CL) {
      const written = await writeToCityLifestyle({ ...data, profileImage: photos.profileImage || "", spouseProfileImage: photos.spouseProfileImage || "" }, adminId);
      if (written.blocked) throw new AppError("This number is on the Block List.", 400);
      data.clMemberId = written.id;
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

// Let's Run-only contact        -> deleted.
// City Lifestyle + Let's Run    -> only the "Let's Run" tag is removed (stays as a City Lifestyle contact).
// City Lifestyle-only contact   -> not deleted here (delete it in City Lifestyle).
const deleteContacts = async (ids) => {
  const list = (Array.isArray(ids) ? ids : []).filter((x) => /^[a-f0-9]{24}$/i.test(String(x)));
  if (list.length === 0) throw new AppError("Select at least one contact.", 400);

  const docs = await ContactBook.find({ _id: { $in: list } })
    .select("tags profileImagePublicId spouseProfileImagePublicId")
    .lean();

  const toDelete = docs.filter((d) => !(d.tags || []).includes(TAG_CL));
  const toDetach = docs.filter((d) => (d.tags || []).includes(TAG_CL) && (d.tags || []).includes(TAG_LR));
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
   IMPORT (Excel / CSV)   tag "cl" -> City Lifestyle,  tag "lr" -> Let's Run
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

  if (String(fileName).toLowerCase().endsWith(".xlsx")) {
    await workbook.xlsx.load(buffer);
    return workbook.worksheets[0];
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

// tag "cl": saved in the City Lifestyle Contact Book (and shown here with the
//           "City Lifestyle" tag).  tag "lr": saved in Let's Run only.
// A number that already exists (under any tag) is NOT added twice: it gets the
// chosen tag too, names are merged and empty fields are filled.
const importContacts = async (buffer, fileName, tagInput, adminId = null) => {
  const tag = normalizeTag(tagInput);
  if (tag === TAG_CL && !isCityLifestyleConfigured()) throw new AppError(CL_NOT_CONNECTED, 400);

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
      let clMemberId = "";
      if (tag === TAG_CL) {
        const written = await writeToCityLifestyle(inc, adminId);
        if (written.blocked) {
          problem(row, "Number is on the Block List");
          continue;
        }
        clMemberId = written.id;
      }

      const r = await upsertOne(inc, { tag, clMemberId, stamp: "" });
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

const SORTABLE = ["name", "mobile", "companyName", "profession", "city", "createdAt", "lastRegisteredAt"];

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
  // source = "cl" | "lr"  (a contact with both tags shows under both)
  if (query.source === TAG_CL || query.source === TAG_LR) filter.tags = query.source;
  return filter;
};

const buildSort = (query = {}) => {
  const field = SORTABLE.includes(query.sortBy) ? query.sortBy : "createdAt";
  const dir = String(query.sortOrder).toLowerCase() === "asc" ? 1 : -1;
  return { [field]: dir, _id: -1 };
};

const listContacts = async (query = {}) => {
  await ensureCityLifestyleFresh();

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limitRaw = parseInt(query.limit, 10);
  const all = limitRaw === 0 || limitRaw >= 100000 || String(query.limit).toLowerCase() === "all";
  const limit = all ? 0 : Math.min(Math.max(limitRaw || 10, 1), 500);

  // Tab counts follow the search + status, not the source tab itself.
  const { source: _ignored, ...countQuery } = query;
  const countFilter = buildFilter(countQuery);
  const filter = buildFilter(query);

  const [total, allCount, clCount, lrCount] = await Promise.all([
    ContactBook.countDocuments(filter),
    ContactBook.countDocuments(countFilter),
    ContactBook.countDocuments({ ...countFilter, tags: TAG_CL }),
    ContactBook.countDocuments({ ...countFilter, tags: TAG_LR }),
  ]);

  let cursor = ContactBook.find(filter).sort(buildSort(query));
  if (limit) cursor = cursor.skip((page - 1) * limit).limit(limit);
  const docs = await cursor;

  return {
    items: docs.map(serialize),
    total,
    totalPages: limit ? Math.max(1, Math.ceil(total / limit)) : 1,
    page: limit ? page : 1,
    summary: { all: allCount, cl: clCount, lr: lrCount },
    cityLifestyleConnected: isCityLifestyleConfigured(),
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
  return { professions: clean(professions), references: clean(references) };
};

const exportContacts = async (query, res) => {
  const filter = buildFilter(query);
  const ids = String(query.ids || "").split(",").filter((x) => /^[a-f0-9]{24}$/i.test(x));
  if (ids.length) filter._id = { $in: ids };
  const rows = await ContactBook.find(filter).sort({ createdAt: 1, _id: 1 }).lean();

  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Let's Run";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Contact Book");
  sheet.columns = [
    { header: "No.", key: "no", width: 6 },
    { header: "Full Name", key: "name", width: 30 },
    { header: "Status", key: "status", width: 10 },
    { header: "WhatsApp Number", key: "mobile", width: 16 },
    { header: "Company Name", key: "companyName", width: 24 },
    { header: "Designation", key: "designation", width: 18 },
    { header: "Company Category", key: "profession", width: 22 },
    { header: "Address", key: "address", width: 30 },
    { header: "Area", key: "area", width: 16 },
    { header: "Instagram Link", key: "instagram", width: 28 },
    { header: "Relationship", key: "relationship", width: 12 },
    { header: "Spouse Name", key: "spouseName", width: 22 },
    { header: "Spouse Mobile Number", key: "spouseMobile", width: 18 },
    { header: "Spouse Instagram Link", key: "spouseInstagram", width: 28 },
    { header: "Spouse Category", key: "spouseProfession", width: 20 },
    { header: "Reference", key: "references", width: 28 },
    { header: "Email", key: "email", width: 28 },
    { header: "City", key: "city", width: 14 },
    { header: "State", key: "state", width: 14 },
    { header: "Source", key: "source", width: 26 },
    { header: "Source Note", key: "sourceNote", width: 18 },
    { header: "Remark", key: "remark", width: 28 },
    { header: "Runs Registered", key: "count", width: 16 },
    { header: "Last Registered", key: "last", width: 22 },
  ];
  sheet.getRow(1).font = { bold: true };

  const dash = (v) => (v === undefined || v === null || String(v).trim() === "" ? "-" : v);
  const insta = (id) => (id ? `https://instagram.com/${id}` : "-");
  const fmt = (d) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "-");

  rows.forEach((r, i) =>
    sheet.addRow({
      no: i + 1,
      name: r.name,
      status: r.memberStatus || "Active",
      mobile: r.mobile,
      companyName: dash(r.companyName),
      designation: dash(r.designation),
      profession: dash(r.profession),
      address: dash(r.address),
      area: dash(r.area),
      instagram: insta(r.instagramId),
      relationship: r.relationship || "Single",
      spouseName: dash(r.spouseName),
      spouseMobile: dash(r.spouseMobile),
      spouseInstagram: insta(r.spouseInstagramId),
      spouseProfession: dash(r.spouseProfession),
      references: r.references && r.references.length ? r.references.join(", ") : "-",
      email: dash(r.email),
      city: dash(r.city),
      state: dash(r.state),
      source: (r.tags || []).map((t) => TAG_LABEL[t]).join(", ") || "-",
      sourceNote: dash(r.sourceNote),
      remark: dash(r.remark),
      count: r.registrationCount || 0,
      last: fmt(r.lastRegisteredAt),
    })
  );

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="Contact_Book.xlsx"');
  await workbook.xlsx.write(res);
  res.end();
};

/* =========================================================
   BACKFILL (npm run contactbook:backfill)
   ========================================================= */

// 1) rows saved before tags existed -> tag "lr"
// 2) everybody who already registered (oldest first, so the oldest name is the base)
// 3) the City Lifestyle Contact Book (when CITY_LIFESTYLE_MONGO_URI is set)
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

  let cityLifestyle = null;
  if (isCityLifestyleConfigured()) cityLifestyle = await syncFromCityLifestyle({ full: true });

  return { created, merged, skipped, cityLifestyle };
};

module.exports = {
  syncRegistration,
  syncFromCityLifestyle,
  importContacts,
  listContacts,
  getFilterOptions,
  createContact,
  updateContact,
  deleteContacts,
  exportContacts,
  backfillFromRegistrations,
};
