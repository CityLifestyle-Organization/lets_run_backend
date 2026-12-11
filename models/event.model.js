const mongoose = require("mongoose");

const eventSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    // Stable, human-readable event identifier used as the prefix for
    // that event's booking numbers (e.g. "EVT001-BK001"). Assigned once,
    // atomically, from the shared EVENT_SEQ counter (see
    // utils/generateEventCode.js) — at creation time for new events via
    // eventService.createEvent, or lazily/self-healingly for pre-existing
    // events that predate this field via eventService.getOrCreateEventCode
    // (called from bookingService.createBooking). Never reassigned once
    // set, so it stays stable for the lifetime of the event.
    // `sparse: true` lets existing documents with no eventCode yet
    // coexist under the `unique` index until they're backfilled.
    // Edition label of this event (e.g. "Parv 6"). Shown in Event History
    // instead of the event title. Optional at schema level so events that
    // existed before this field was added keep working (the UI falls back
    // to the title when it is empty).
    edition: {
      type: String,
      trim: true,
      default: "",
    },
    eventCode: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
    },
    startDateTime: {
      type: Date,
      required: true,
    },
    endDateTime: {
      type: Date,
      required: true,
    },
    venueName: {
      type: String,
      required: true,
      trim: true,
    },
    latitude: {
      type: String,
      required: true,
    },
    longitude: {
      type: String,
      required: true,
    },
    address: {
      type: String,
      required: true,
    },
    // Shown in the WhatsApp invitation ({{8}} Dress Code) and on /ticket.
    dressCode: {
      type: String,
      trim: true,
      default: "Traditional",
    },
    // Optional short Google Maps link for {{11}} Venue Location. When empty,
    // a Google Maps link is built from latitude/longitude instead.
    mapLink: {
      type: String,
      trim: true,
      default: "",
    },
    image: {
      type: String,
      default: "",
    },
    imagePublicId: {
      type: String,
      default: "",
    },
    // Let's Run details that used to live in .env - now set per event so a new
    // edition needs no .env change / restart. All optional.
    //   whatsappTitle               -> title in the registration WhatsApp message
    //                                  (blank = "LET'S RUN <edition>")
    //   distanceText                -> distance line in that message (e.g. "3 KM / 5 KM")
    whatsappTitle: { type: String, trim: true, default: "" },
    distanceText: { type: String, trim: true, default: "" },
    // WhatsApp templates of this event (name + language as approved at the provider).
    // Blank = the template named in .env. Variables must keep the same count / order:
    //   waDetailsTemplate  -> "registration confirmed" message 
    //   waReminderTemplate -> attendance Yes / No reminder 
    waDetailsTemplate: { type: String, trim: true, default: "" },
    waDetailsLanguage: { type: String, trim: true, default: "" },
    waReminderTemplate: { type: String, trim: true, default: "" },
    waReminderLanguage: { type: String, trim: true, default: "" },
    // What {{1}}, {{2}} ... of each template are, in order (comma separated keys, see
    // utils/waTemplateVars.js). Blank = the default order. Lets ANY template layout work.
    waDetailsVars: { type: String, trim: true, default: "" },
    waReminderVars: { type: String, trim: true, default: "" },
    // Let's Run page / pass backgrounds, set per event from Create / Edit Event
    // (no code change needed for a new edition). Every one is optional: when it
    // is empty the bundled default background of the website is used.
    //   formBgDesktop / formBgMobile  -> public form  /lets-run
    //   passBgDesktop / passBgMobile  -> entry pass   /ticket?qr=...
    // Mobile empty -> the desktop image is used on phones too.
    runImages: {
      formBgDesktop: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      formBgMobile: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      passBgDesktop: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      passBgMobile: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
      // logo at the top of the attendance Yes / No page (/rsvp/...)
      rsvpLogo: { url: { type: String, default: "" }, publicId: { type: String, default: "" } },
    },
    termsConditions: {
      type: String,
      required: true,
    },

    videoLinks: [
      {
        type: String,
      },
    ],
    isActive: {
      type: Boolean,
      default: true,
    },
    // Explicit, persisted lifecycle status — separate from `isActive`
    // (which stays a manually-controlled admin flag and is never touched
    // by expiry logic; see changeEventStatus/updateEvent in
    // event.service.js). This field only ever tracks time-based expiry:
    // "Expired" once endDateTime has passed, "Active" otherwise. Kept in
    // sync lazily (no cron/scheduler) — see
    // eventService.syncEventExpiryStatus, called from the read/update
    // paths where an Event is loaded.
    status: {
      type: String,
      enum: ["Active", "Expired"],
      default: "Active",
    },
    // Tracks which Admin created this event. Not required so existing
    // documents created before this field was added continue to work —
    // they simply resolve to createdBy: null / not populated.
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },

    // Soft-delete fields, matching the same pattern already used on
    // Booking (isDeleted / deletedAt / deletedBy). Deleting an event
    // never hard-removes the document — see eventService.deleteEvent.
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
  },
  {
    timestamps: true,
  }

);

module.exports = mongoose.model("Event", eventSchema);