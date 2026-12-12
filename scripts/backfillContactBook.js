// Puts everybody who has ALREADY registered for Let's Run into the Contact Book
// and (when CITY_LIFESTYLE_MONGO_URI is set) copies the City Lifestyle Contact Book in.
//   npm run contactbook:backfill
// Safe to run more than once.
require("dotenv").config();

const mongoose = require("mongoose");
const connectDB = require("../config/db");
const { backfillFromRegistrations } = require("../services/contactBook.service");

(async () => {
  await connectDB();
  const result = await backfillFromRegistrations();
  console.log(`Let's Run registrations: ${result.created} added, ${result.merged} merged (same number), ${result.skipped} skipped.`);
  if (result.cityLifestyle) {
    const c = result.cityLifestyle;
    console.log(`City Lifestyle: ${c.created} added, ${c.merged} merged, ${c.detached} removed.`);
  } else {
    console.log("City Lifestyle: skipped (CITY_LIFESTYLE_MONGO_URI is not set).");
  }
  await mongoose.disconnect();
  process.exit(0);
})().catch((error) => {
  console.error("Backfill failed:", error.message);
  process.exit(1);
});
