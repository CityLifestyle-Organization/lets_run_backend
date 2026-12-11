const mongoose = require("mongoose");
const Event = require("../models/event.model");
const RunRegistration = require("../models/runRegistration.model");
const uploadImage = require("../utils/localUpload.util");
const deleteLocalFile = require("../utils/deleteLocalFile");
const generateEventCode = require("../utils/generateEventCode");
const { normalizeVarKeys } = require("../utils/waTemplateVars");

// ================= EVENT EXPIRY STATUS SYNC (NO CRON) =================
// Persists the derived expiry status onto the Event document itself,
// without any scheduler/cron/background job — it is called inline from
// the existing read/update paths below (getEventById, getAllEvents,
// updateEvent), so the stored `status` field self-heals to the correct
// value the next time the event is touched by the app, and the database
// explicitly reflects "Expired" once endDateTime has passed.
//
// Deliberately independent of `isActive`: `isActive` remains a manual
// admin-controlled flag (changed only via changeEventStatus) and is
// never read or written here.
//
// Only issues a write when the stored value actually needs to change,
// so a normal (non-expired) read path costs zero extra writes. Works on
// both a full Mongoose document and a lean object — either way `event`
// is mutated in place so the caller's already-fetched object reflects
// the corrected value immediately, with no second read required.
const syncEventExpiryStatus = async (event) => {
  const expectedStatus =
    event.endDateTime && new Date(event.endDateTime) < new Date()
      ? "Expired"
      : "Active";

  if (event.status === expectedStatus) {
    return event;
  }

  await Event.updateOne({ _id: event._id }, { $set: { status: expectedStatus } });
  event.status = expectedStatus;

  return event;
};

// ================= LET'S RUN BACKGROUND IMAGES =================
// Four optional images per event (see runImages in event.model.js). Files come
// from multer `upload.fields` as { image: [file], formBgDesktop: [file], ... }.
// A body flag  remove<Name>=true  clears one of them (back to the default).
const RUN_IMAGE_KEYS = ["formBgDesktop", "formBgMobile", "passBgDesktop", "passBgMobile", "rsvpLogo"];
const firstFile = (files, key) => (files && files[key] && files[key][0]) || null;

// current: the event's existing runImages (plain object). Returns the new runImages
// and the old public ids that must be deleted from disk after the save.
const buildRunImages = async (current = {}, files = {}, body = {}) => {
  const next = {};
  const toDelete = [];

  for (const key of RUN_IMAGE_KEYS) {
    const old = (current && current[key]) || {};
    let entry = { url: old.url || "", publicId: old.publicId || "" };

    const file = firstFile(files, key);
    const remove = String(body[`remove${key[0].toUpperCase()}${key.slice(1)}`] || "") === "true";

    if (file) {
      const uploaded = await uploadImage(file, "event-management/events");
      if (entry.publicId) toDelete.push(entry.publicId);
      entry = { url: uploaded.url, publicId: uploaded.public_id };
    } else if (remove) {
      if (entry.publicId) toDelete.push(entry.publicId);
      entry = { url: "", publicId: "" };
    }
    next[key] = entry;
  }
  return { runImages: next, toDelete };
};

// Create Event
exports.createEvent = async (data, files, adminId) => {
  const file = firstFile(files, "image");
  let imageUrl = "";
  let imagePublicId = "";

  if (file) {
    const uploadedImage = await uploadImage(
      file,
      "event-management/events"
    );

    imageUrl = uploadedImage.url;
    imagePublicId = uploadedImage.public_id;
  }

  // Assigned once, atomically, and never changed afterward — see
  // eventCode's comment in event.model.js.
  const eventCode = await generateEventCode();
  const { runImages } = await buildRunImages({}, files, data);

  const event = await Event.create({
    title: data.title,
    edition: data.edition,
    description: data.description,
    startDateTime: data.startDateTime,
    endDateTime: data.endDateTime,
    venueName: data.venueName,
    latitude: data.latitude,
    longitude: data.longitude,
    address: data.address,
    termsConditions: data.termsConditions,
    dressCode: (data.dressCode || "").trim() || "Traditional",
    mapLink: (data.mapLink || "").trim(),
    whatsappTitle: (data.whatsappTitle || "").trim(),
    distanceText: (data.distanceText || "").trim(),
    waDetailsTemplate: (data.waDetailsTemplate || "").trim(),
    waDetailsLanguage: (data.waDetailsLanguage || "").trim(),
    waReminderTemplate: (data.waReminderTemplate || "").trim(),
    waReminderLanguage: (data.waReminderLanguage || "").trim(),
    waDetailsVars: normalizeVarKeys(data.waDetailsVars, "Registration template variables"),
    waReminderVars: normalizeVarKeys(data.waReminderVars, "Reminder template variables"),
    videoLinks: data.videoLinks ? JSON.parse(data.videoLinks) : [],
    image: imageUrl,
    imagePublicId: imagePublicId,
    runImages,
    createdBy: adminId || null,
    eventCode,
    // Written explicitly (not left to the schema default alone) so every
    // new event is guaranteed to have this field stored in MongoDB from
    // the moment it's created, regardless of the schema default.
    isDeleted: false,
  });

  return event;
};

// Get Event By Id
exports.getEventById = async (id) => {
  const event = await Event.findOne({ _id: id, isDeleted: { $ne: true } })
    .populate("createdBy", "name")
    .lean();

  if (!event) {
    return null;
  }

  await syncEventExpiryStatus(event);

  return { ...event, ticketTypes: [] };
};

// Get All Events
exports.getAllEvents = async (query) => {
  const page = parseInt(query.page) || 1;
  const limit = parseInt(query.limit) || 10;
  const search = query.search || "";

  const filter = { isDeleted: { $ne: true } };

  // Status filter (same meaning as the list: an ended event is "Expired" whatever its switch):
  //   active   = switched on, not ended    inactive = switched off, not ended    expired = ended
  const statusFilter = String(query.status || "").trim().toLowerCase();
  const now = new Date();
  const notEnded = [{ endDateTime: { $gte: now } }, { endDateTime: null }, { endDateTime: { $exists: false } }];
  if (statusFilter === "expired") {
    filter.endDateTime = { $lt: now };
  } else if (statusFilter === "active") {
    filter.isActive = true;
    filter.$or = notEnded;
  } else if (statusFilter === "inactive") {
    filter.isActive = { $ne: true };
    filter.$or = notEnded;
  }

  if (search) {
    filter.title = {
      $regex: search,
      $options: "i",
    };
  }

  const total = await Event.countDocuments(filter);

  const events = await Event.find(filter)
    .populate("createdBy", "name")
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  // Self-heals each event's persisted `status` before returning — see
  // syncEventExpiryStatus. Does not touch isActive.
  await Promise.all(events.map((event) => syncEventExpiryStatus(event)));

  return {
    success: true,
    message: "Events fetched successfully.",
    data: events,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
};

// Update Event
exports.updateEvent = async (id, data, files) => {
  const file = firstFile(files, "image");
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new Error("Invalid Event ID");
  }

  const event = await Event.findOne({ _id: id, isDeleted: { $ne: true } });

  if (!event) {
    throw new Error("Event not found");
  }

  let imageUrl = event.image;
  let imagePublicId = event.imagePublicId;

  const { runImages, toDelete } = await buildRunImages(
    event.runImages ? event.runImages.toObject?.() || event.runImages : {},
    files,
    data
  );

  if (file) {
    const uploadedImage = await uploadImage(
      file,
      "event-management/events"
    );

    imageUrl = uploadedImage.url;
    imagePublicId = uploadedImage.public_id;
  }

  // isActive is intentionally left untouched here — it is only ever
  // changed through changeEventStatus. This guarantees that editing an
  // event that is already expired/inactive can never flip it back to
  // Active as a side effect of the update.
  const updatedEvent = await Event.findByIdAndUpdate(
    id,
    {
      title: data.title,
      edition: data.edition !== undefined ? data.edition : event.edition,
      description: data.description,
      startDateTime: data.startDateTime,
      endDateTime: data.endDateTime,
      venueName: data.venueName,
      latitude: data.latitude,
      longitude: data.longitude,
      address: data.address,
      termsConditions: data.termsConditions,
      dressCode:
        data.dressCode !== undefined
          ? (data.dressCode || "").trim() || "Traditional"
          : event.dressCode,
      mapLink: data.mapLink !== undefined ? (data.mapLink || "").trim() : event.mapLink,
      whatsappTitle: data.whatsappTitle !== undefined ? (data.whatsappTitle || "").trim() : event.whatsappTitle,
      distanceText: data.distanceText !== undefined ? (data.distanceText || "").trim() : event.distanceText,
      waDetailsTemplate: data.waDetailsTemplate !== undefined ? (data.waDetailsTemplate || "").trim() : event.waDetailsTemplate,
      waDetailsLanguage: data.waDetailsLanguage !== undefined ? (data.waDetailsLanguage || "").trim() : event.waDetailsLanguage,
      waReminderTemplate: data.waReminderTemplate !== undefined ? (data.waReminderTemplate || "").trim() : event.waReminderTemplate,
      waReminderLanguage: data.waReminderLanguage !== undefined ? (data.waReminderLanguage || "").trim() : event.waReminderLanguage,
      waDetailsVars:
        data.waDetailsVars !== undefined
          ? normalizeVarKeys(data.waDetailsVars, "Registration template variables")
          : event.waDetailsVars,
      waReminderVars:
        data.waReminderVars !== undefined
          ? normalizeVarKeys(data.waReminderVars, "Reminder template variables")
          : event.waReminderVars,
      videoLinks: data.videoLinks
        ? JSON.parse(data.videoLinks)
        : event.videoLinks,
      image: imageUrl,
      imagePublicId: imagePublicId,
      runImages,
    },
    {
      new: true,
      runValidators: true,
    }
  ).populate("createdBy", "name");

  // replaced / removed background files are no longer needed
  for (const publicId of toDelete) {
    await deleteLocalFile(publicId);
  }

  // endDateTime may have just changed (earlier or later), so re-resolve
  // and persist the correct expiry status immediately rather than
  // waiting for the next read.
  await syncEventExpiryStatus(updatedEvent);

  return updatedEvent;
};

// Delete Event
// ================= MANUAL EVENT DELETE (SOFT DELETE - NOTHING ELSE IS REMOVED) =================
// Only ever called from eventController.deleteEvent (an Admin explicitly
// deletes an Event). The Event is just hidden (isDeleted = true, same
// convention as Contact / Booking); EVERYTHING else is left exactly as it is:
//
//     - Bookings, BookingTickets and TicketTypes
//     - Guest List (Contact) rows, their passes / approval / edition
//     - Contact Book (Member) rows and their "Past: <edition>" tag
//     - Event History rows
//     - Form Links and their progress
//     - every file (QR images, ticket PDFs, photos, event banner)
//
// So no data is lost and nothing needs to be rebuilt. The event no longer
// shows in the Events list / dropdowns and can no longer be picked for new
// records.
exports.deleteEvent = async (id, adminId) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new Error("Invalid Event ID");
  }

  const event = await Event.findOne({ _id: id, isDeleted: { $ne: true } });

  if (!event) {
    throw new Error("Event not found");
  }

  await Event.updateOne(
    { _id: id },
    {
      $set: {
        isDeleted: true,
        deletedAt: new Date(),
        deletedBy: adminId || null,
        isActive: false,
      },
    }
  );

  // "Let's Run" event: its run registrations (Run Report rows) are deleted with
  // the event, together with their QR image files. Other events are untouched.
  const runs = await RunRegistration.find({ eventId: id }).select("qrImagePublicId").lean();
  const result = await RunRegistration.deleteMany({ eventId: id });
  const runRegistrationsRemoved = result.deletedCount || 0;
  for (const run of runs) {
    await deleteLocalFile(run.qrImagePublicId);
  }

  return {
    success: true,
    message: "Event deleted successfully.",
    data: { runRegistrationsRemoved },
  };
};

// Change Event Status
exports.changeEventStatus = async (id) => {
  const event = await Event.findOne({ _id: id, isDeleted: { $ne: true } });

  if (!event) {
    throw new Error("Event not found");
  }

  const updatedEvent = await Event.findByIdAndUpdate(
    id,
    {
      isActive: !event.isActive,
    },
    {
      new: true,
      runValidators: false,
    }
  ).populate("createdBy", "name");

  await syncEventExpiryStatus(updatedEvent);

  return {
    success: true,
    message: "Event status updated successfully.",
    data: updatedEvent,
  };
};