// models/cityLifestyleMember.model.js
//
// The City Lifestyle Contact Book row (collection "members") and Block List
// (collection "blockedpeople"), opened on the SECOND connection. Same fields
// and defaults as City Lifestyle's models/member.model.js, so a row written
// from Let's Run looks exactly like one added in City Lifestyle.
// autoIndex is OFF: the unique mobile index already exists in that database.
const mongoose = require("mongoose");

const str = (def = "") => ({ type: String, trim: true, default: def });

const memberSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    mobile: str(),
    mobileStatus: { type: String, enum: ["valid", "invalid", "duplicate"], default: "valid" },
    importNote: str(),
    email: str(),
    profession: str(),
    companyName: str(),
    area: str(),
    city: str(),
    state: str(),
    designation: str(),
    address: str(),
    instagramId: str(),
    relationship: { type: String, enum: ["Single", "Couple"], default: "Single" },
    spouseName: str(),
    spouseMobile: str(),
    spouseInstagramId: str(),
    spouseProfession: str(),
    profileImage: str(),
    profileImagePublicId: str(),
    spouseProfileImage: str(),
    spouseProfileImagePublicId: str(),
    references: { type: [{ type: String, trim: true }], default: [] },
    source: str(),
    remark: str(),
    memberStatus: str("Active"),
    movedTo: { type: Array, default: [] },
    // "cl" = City Lifestyle contact, "lr" = copied from Let's Run.
    sources: { type: [String], default: ["cl"] },
    createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: true, autoIndex: false }
);

const blockedPersonSchema = new mongoose.Schema({ mobileNumber: String }, { strict: false, autoIndex: false });

const getCityLifestyleModels = (connection) => ({
  Member: connection.models.Member || connection.model("Member", memberSchema),
  BlockedPerson: connection.models.BlockedPerson || connection.model("BlockedPerson", blockedPersonSchema),
});

module.exports = { getCityLifestyleModels };
