// Copies the Let's Run data from the OLD (City Lifestyle) database into this NEW
// Let's Run database. The old database is only READ - nothing there is changed.
//
//   OLD_MONGO_URI = old City Lifestyle database   (read only)
//   MONGO_URI     = new Let's Run database        (written)
//
//   npm run migrate:dry        -> shows what would be copied, writes nothing
//   npm run migrate            -> copies (rows already in the new DB are left as they are)
//   npm run migrate -- --overwrite    -> also REPLACES rows that already exist in the new DB
//   npm run migrate -- --with-users   -> also copies the scan-only (checker) users
//   npm run migrate -- --no-admins    -> do not copy the admin accounts
//
// Copied (same _id, so every link between rows keeps working):
//   events            only the "Let's Run" events (by title)
//   runregistrations  every run registration (Run Report, QR passes, scan status, reminder answers)
//   admins            admin logins (same password, so the same email + password work)
//   formsettings      the Let's Run Open / Close switch
//   counters          RUN_* (registration numbers continue, nothing repeats, and the
//                     "new time" WhatsApp is not sent again to everybody)
//   (users            only with --with-users)
require("dotenv").config();
const mongoose = require("mongoose");

const args = new Set(process.argv.slice(2));
const DRY = args.has("--dry-run");
const OVERWRITE = args.has("--overwrite");
const WITH_USERS = args.has("--with-users");
const WITH_ADMINS = !args.has("--no-admins");

const RUN_TITLE = /\blet[^a-z0-9\s]?s\s*run\b/i;

const main = async () => {
  const { OLD_MONGO_URI, MONGO_URI } = process.env;
  if (!OLD_MONGO_URI || !MONGO_URI) {
    console.error("Set OLD_MONGO_URI (old database) and MONGO_URI (new Let's Run database) in .env");
    process.exit(1);
  }
  if (OLD_MONGO_URI === MONGO_URI) {
    console.error("OLD_MONGO_URI and MONGO_URI are the SAME. The new Let's Run database must be a different one. Stopped.");
    process.exit(1);
  }

  const oldConn = await mongoose.createConnection(OLD_MONGO_URI).asPromise();
  const newConn = await mongoose.createConnection(MONGO_URI).asPromise();
  console.log(`OLD (read only): ${oldConn.host}/${oldConn.name}`);
  console.log(`NEW (write)    : ${newConn.host}/${newConn.name}`);
  console.log(DRY ? "DRY RUN - nothing will be written.\n" : "");

  const copy = async (collection, filter) => {
    const rows = await oldConn.collection(collection).find(filter).toArray();
    if (!rows.length) {
      console.log(`${collection.padEnd(18)} 0 found`);
      return rows;
    }
    if (DRY) {
      console.log(`${collection.padEnd(18)} ${rows.length} would be copied`);
      return rows;
    }
    const ops = rows.map((doc) =>
      OVERWRITE
        ? { replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } }
        : { updateOne: { filter: { _id: doc._id }, update: { $setOnInsert: doc }, upsert: true } }
    );
    const result = await newConn.collection(collection).bulkWrite(ops, { ordered: false });
    const added = result.upsertedCount || 0;
    const changed = result.modifiedCount || 0;
    console.log(`${collection.padEnd(18)} ${rows.length} found -> ${added} added, ${changed} replaced, ${rows.length - added - changed} already there`);
    return rows;
  };

  if (WITH_ADMINS) await copy("admins", {});
  if (WITH_USERS) await copy("users", {});

  const events = await copy("events", { title: RUN_TITLE });
  await copy("runregistrations", {});
  await copy("formsettings", { key: "letsRunForm" });
  await copy("counters", { name: /^RUN_/ });

  // New event codes (EVT###) continue after the highest copied one.
  const codes = events.map((e) => parseInt(String(e.eventCode || "").replace(/\D/g, ""), 10)).filter(Number.isFinite);
  if (codes.length && !DRY) {
    await newConn.collection("counters").updateOne(
      { name: "EVENT_SEQ" },
      { $max: { sequence: Math.max(...codes) } },
      { upsert: true }
    );
  }

  // Sanity numbers
  if (!DRY) {
    const [runs, scanned] = await Promise.all([
      newConn.collection("runregistrations").countDocuments({}),
      newConn.collection("runregistrations").countDocuments({ scannedAt: { $ne: null } }),
    ]);
    console.log(`\nNew database now has ${runs} run registrations (${scanned} already scanned).`);
  }

  await oldConn.close();
  await newConn.close();
  console.log("\nDone.");
};

main().catch((error) => {
  console.error("Migration failed:", error.message);
  process.exit(1);
});
