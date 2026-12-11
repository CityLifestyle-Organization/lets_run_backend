const mongoose = require("mongoose");

/**
 * ContactBook - one person, saved ONCE per mobile number.
 *
 * Filled automatically when somebody REGISTERS for Let's Run (public form or
 * the /run/<token> link). The same number registering again - in this run or
 * any later run - never makes a second row: the names are merged
 * (utils/mergeNames.js) and the counters are updated.
 */
const contactBookSchema = new mongoose.Schema(
  {
    // Merged name. Same number + different name => "Karan Patel / Ramesh Shah".
    name: { type: String, required: true, trim: true },

    // 10-digit local number (91 removed). UNIQUE: this is what stops duplicates.
    mobile: { type: String, required: true, trim: true, unique: true, index: true },

    email: { type: String, trim: true, lowercase: true, default: "" },

    // Every different name this number was registered with (for reference).
    namesSeen: { type: [String], default: [] },

    // How many times this number registered (once per run).
    registrationCount: { type: Number, default: 0 },
    firstRegisteredAt: { type: Date, default: null },
    lastRegisteredAt: { type: Date, default: null },

    // "registration" = added automatically, "manual" = added/edited by an admin.
    source: { type: String, enum: ["registration", "manual", "import"], default: "registration" },
  },
  { timestamps: true }
);

contactBookSchema.index({ name: 1 });
contactBookSchema.index({ createdAt: -1 });

module.exports = mongoose.model("ContactBook", contactBookSchema);
