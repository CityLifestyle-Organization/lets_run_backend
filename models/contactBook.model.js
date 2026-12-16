const mongoose = require("mongoose");

/**
 * ContactBook - same fields as the Contact Book (Member) of City Lifestyle,
 * but in Let's Run's OWN database. One row per mobile number.
 *
 * It also shows the City Lifestyle (tag "cl") and Cafe Launching (tag "cafe")
 * Contact Books. Rows are added automatically when somebody REGISTERS for Let's Run (name +
 * mobile (+ email) only - the other fields stay empty and can be filled by an
 * admin with Edit). The same number registering again never makes a second
 * row: the names are merged (utils/mergeNames.js).
 */
const str = (def = "") => ({ type: String, trim: true, default: def });

const contactBookSchema = new mongoose.Schema(
  {
    // Merged name. Same number + different name => "Karan Patel / Ramesh Shah".
    name: { type: String, required: true, trim: true },

    // 10-digit local number (91 removed). UNIQUE: this is what stops duplicates.
    mobile: { type: String, required: true, trim: true, unique: true, index: true },

    email: { type: String, trim: true, lowercase: true, default: "" },
    profession: str(), // = Company Category
    companyName: str(),
    area: str(),
    city: str(),
    state: str(),

    designation: str(),
    address: str(),
    // Bare Instagram username (no "@" / link).
    instagramId: str(),
    relationship: { type: String, enum: ["Single", "Couple"], default: "Single" },
    spouseName: str(),
    spouseMobile: str(),
    spouseInstagramId: str(),
    spouseProfession: str(), // = Spouse Category

    // `*Image` = public URL, `*PublicId` = path under uploads/ used to delete it.
    profileImage: str(),
    profileImagePublicId: str(),
    spouseProfileImage: str(),
    spouseProfileImagePublicId: str(),

    references: { type: [{ type: String, trim: true }], default: [] },

    // Free note (City Lifestyle's old "Source" text, e.g. "Instagram").
    sourceNote: str(),
    remark: str(),
    memberStatus: { type: String, enum: ["Active", "Inactive"], default: "Active" },

    // ---- Where the contact comes from ----
    // "cl" = Parv, "creator" = City Lifestyle, "lr" = Let's Run, "cafe" = Achieve, "sparkle" = Sparkle. The SAME
    // number in two apps has both tags (one row, two tags).
    tags: { type: [{ type: String, enum: ["cl", "lr", "cafe", "creator", "sparkle"] }], default: [], index: true },
    // _id of the City Lifestyle / Cafe Launching member (when tagged).
    clMemberId: { type: String, default: "" },
    cafeMemberId: { type: String, default: "" },
    creatorMemberId: { type: String, default: "" },
    sparkleMemberId: { type: String, default: "" },
    // Mark the rows seen by the last full sync of that app.
    clSyncStamp: { type: String, default: "" },
    cafeSyncStamp: { type: String, default: "" },
    creatorSyncStamp: { type: String, default: "" },
    sparkleSyncStamp: { type: String, default: "" },

    // ---- Let's Run extras ----
    // Every different name this number was registered with.
    namesSeen: { type: [String], default: [] },
    // How many runs this number registered for.
    registrationCount: { type: Number, default: 0 },
    firstRegisteredAt: { type: Date, default: null },
    lastRegisteredAt: { type: Date, default: null },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
  },
  { timestamps: true }
);

contactBookSchema.index({ name: 1 });
contactBookSchema.index({ createdAt: -1 });

module.exports = mongoose.model("ContactBook", contactBookSchema);
