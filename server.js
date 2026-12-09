const path = require("path");
// Always read the .env that sits next to server.js (iisnode's working folder can differ),
// and let it WIN over any old value already present in the process environment.
require("dotenv").config({ path: path.join(__dirname, ".env"), override: true });

const app = require("./app");
const connectDB = require("./config/db");

const PORT = process.env.PORT || 5001;

const startServer = async () => {
  await connectDB();

  console.log(
    `[lets-run] confirmation template: ${process.env.CHATBOX_LETS_RUN_DETAILS_TEMPLATE_NAME || "(details template NOT set)"} | build: details-template-v1`
  );

  app.listen(PORT, () => {
    console.log(`Let's Run API running in ${process.env.NODE_ENV || "development"} mode on port ${PORT}`);
  });

  // Sends the "new time" WhatsApp once when the Let's Run time in .env changed.
  // Never stops the server if it fails.
  require("./services/runRegistration.service")
    .notifyRunTimeChange()
    .then((result) => console.log("[lets-run] time-change notify:", JSON.stringify(result)))
    .catch((error) => console.error("[lets-run] time-change notify failed:", error.message));
};

startServer();
