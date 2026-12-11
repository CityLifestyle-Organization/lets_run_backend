// Puts everybody who has ALREADY registered for Let's Run into the Contact Book.
//   npm run contactbook:backfill
// Safe to run more than once.
require("dotenv").config();

const mongoose = require("mongoose");
const connectDB = require("../config/db");
const { backfillFromRegistrations } = require("../services/contactBook.service");

(async () => {
  await connectDB();
  const result = await backfillFromRegistrations();
  console.log(`Contact Book updated: ${result.created} added, ${result.merged} merged (same number), ${result.skipped} skipped.`);
  await mongoose.disconnect();
  process.exit(0);
})().catch((error) => {
  console.error("Backfill failed:", error.message);
  process.exit(1);
});
