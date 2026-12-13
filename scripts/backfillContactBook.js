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
  [["cl", "City Lifestyle", "CITY_LIFESTYLE_MONGO_URI"], ["cafe", "Cafe Launching", "CAFE_LAUNCHING_MONGO_URI"]].forEach(([tag, label, env]) => {
    const c = (result.others || {})[tag] || {};
    if (c.skipped) console.log(`${label}: skipped (${env} is not set).`);
    else if (c.error) console.log(`${label}: FAILED - ${c.error}`);
    else console.log(`${label}: ${c.created} added, ${c.merged} merged, ${c.detached} removed.`);
  });
  await mongoose.disconnect();
  process.exit(0);
})().catch((error) => {
  console.error("Backfill failed:", error.message);
  process.exit(1);
});
