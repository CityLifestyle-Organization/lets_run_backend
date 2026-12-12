const mongoose = require("mongoose");

// Tiny key/value store: e.g. "lastClSyncAt" = when City Lifestyle contacts were
// last copied into the Let's Run Contact Book.
const contactBookMetaSchema = new mongoose.Schema(
  { key: { type: String, required: true, unique: true }, value: { type: mongoose.Schema.Types.Mixed, default: null } },
  { timestamps: true }
);

module.exports = mongoose.model("ContactBookMeta", contactBookMetaSchema);
