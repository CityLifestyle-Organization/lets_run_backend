const path = require("path");

// Local ma .env vaparo. Hostinger na Environment variables ne overwrite na karo (override nathi).
require("dotenv").config({ path: path.join(__dirname, ".env") });

const app = require("./app");
const connectDB = require("./config/db");

const PORT = process.env.PORT || 5001;

// 1) Pehla server start karo (Hostinger 3 second ma listen() mange che)
app.listen(PORT, () => {
  console.log(
    `Let's Run API running in ${process.env.NODE_ENV || "development"} mode on port ${PORT}`
  );
});

console.log(
  `[lets-run] confirmation template: ${
    process.env.CHATBOX_LETS_RUN_DETAILS_TEMPLATE_NAME || "(details template NOT set)"
  } | build: details-template-v1`
);

// 2) DB ek j vaar connect karo. Fail thay to server band na thay.
const dbReady = connectDB();

dbReady.catch((err) => console.error("MongoDB connect failed:", err.message));

// 3) DB connect thaya pachhi "new time" WhatsApp notify (fail thay to server na roke)
dbReady
  .then(() => require("./services/runRegistration.service").notifyRunTimeChange())
  .then((result) => console.log("[lets-run] time-change notify:", JSON.stringify(result)))
  .catch((error) => console.error("[lets-run] time-change notify failed:", error.message));