// Run once on the server:  node scripts/fixQrUrls.js
// Old QR links saved with the wrong host (api.citylifestyleindia.com) -> PUBLIC_API_URL
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const mongoose = require("mongoose");
const RunRegistration = require("../models/runRegistration.model");
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const base = process.env.PUBLIC_API_URL.trim().replace(/\/+$/, "");
  const runs = await RunRegistration.find({ qrImage: /\/uploads\// }).select("qrImage").lean();
  let n = 0;
  for (const r of runs) {
    const fixed = base + r.qrImage.slice(r.qrImage.indexOf("/uploads/"));
    if (fixed !== r.qrImage) { await RunRegistration.updateOne({ _id: r._id }, { qrImage: fixed }); n++; }
  }
  console.log(`Checked ${runs.length}, fixed ${n}`);
  await mongoose.disconnect();
})();
