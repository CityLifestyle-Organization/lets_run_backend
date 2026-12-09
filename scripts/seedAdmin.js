// Creates (or updates) the Super Admin of Let's Run.
//   SEED_ADMIN_NAME / SEED_ADMIN_EMAIL / SEED_ADMIN_MOBILE / SEED_ADMIN_PASSWORD in .env
//   npm run seed:admin
require("dotenv").config();

const mongoose = require("mongoose");
const connectDB = require("../config/db");
const Admin = require("../models/admin.model");

const { SEED_ADMIN_NAME, SEED_ADMIN_EMAIL, SEED_ADMIN_MOBILE, SEED_ADMIN_PASSWORD } = process.env;

const run = async () => {
  if (!SEED_ADMIN_EMAIL || !SEED_ADMIN_MOBILE || !SEED_ADMIN_PASSWORD) {
    console.error("Set SEED_ADMIN_EMAIL, SEED_ADMIN_MOBILE and SEED_ADMIN_PASSWORD in .env first.");
    process.exit(1);
  }

  await connectDB();
  const email = SEED_ADMIN_EMAIL.toLowerCase().trim();
  const mobile = SEED_ADMIN_MOBILE.trim();

  const existing = await Admin.findOne({ $or: [{ email }, { mobile }] });
  if (existing) {
    existing.name = SEED_ADMIN_NAME || existing.name;
    existing.email = email;
    existing.mobile = mobile;
    existing.password = SEED_ADMIN_PASSWORD; // hashed by the model
    existing.adminType = "superadmin";
    await existing.save();
    console.log("Existing Super Admin updated.");
  } else {
    await Admin.create({
      name: SEED_ADMIN_NAME || "Super Admin",
      email,
      mobile,
      password: SEED_ADMIN_PASSWORD,
      adminType: "superadmin",
    });
    console.log("Super Admin created.");
  }

  await mongoose.connection.close();
  process.exit(0);
};

run().catch((error) => {
  console.error("Seed failed:", error);
  process.exit(1);
});
