const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const path = require("path");
const { UPLOAD_ROOT } = require("./config/uploadPaths");

const healthRoutes = require("./routes/health.routes");
const authRoutes = require("./routes/auth.routes");
const userRoutes = require("./routes/user.routes");
const adminRoutes = require("./routes/admin.routes");
const eventRoutes = require("./routes/event.routes");
const roleRoutes = require("./routes/role.routes");
const qrRoutes = require("./routes/qr.routes");
const runRegistrationRoutes = require("./routes/runRegistration.routes");
const publicRunRegistrationRoutes = require("./routes/publicRunRegistration.routes");
const publicLetsRunRoutes = require("./routes/publicLetsRun.routes");
const publicInvitationRoutes = require("./routes/publicInvitation.routes");
const publicRsvpRoutes = require("./routes/publicRsvp.routes");
const formSwitchRoutes = require("./routes/formSwitch.routes");
const contactBookRoutes = require("./routes/contactBook.routes");

const app = express();

// ---------- CORS ----------
// CORS_ORIGINS = comma separated list of the sites allowed to call this API, e.g.
//   https://run.citylifestyleindia.com
// The localhost / capacitor entries are for local development and the mobile (APK) app.
const envOrigins = String(process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);

const corsOptions = {
  origin: [
    ...envOrigins,
    "http://localhost:5173",
    "http://localhost:5175",
    "https://localhost",
    "http://localhost",
    "capacitor://localhost",
  ],
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true,
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV !== "production") {
  app.use(morgan("dev"));
}

// ---------- Routes ----------
app.use("/api/health", healthRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/roles", roleRoutes);
app.use("/api/events", eventRoutes);

// Gate scanner (Let's Run QR only)
app.use("/api/qr", qrRoutes);

// Run Registration / Run Report (admin)
app.use("/api/run-registrations", runRegistrationRoutes);
// Open / Close switch of the public form
app.use("/api/form-switches", formSwitchRoutes);
// Contact Book (everybody who registered, one row per mobile number)
app.use("/api/contact-book", contactBookRoutes);

// Public (no login)
app.use("/api/public/run-registration", publicRunRegistrationRoutes); // /run/:token
app.use("/api/public/lets-run", publicLetsRunRoutes); // /lets-run form
app.use("/api/public/invitation", publicInvitationRoutes); // /ticket?qr=<id> pass page
app.use("/api/public/rsvp", publicRsvpRoutes); // Yes / No reminder pages

// WhatsApp Yes / No buttons of the attendance reminder open
//   https://<api-host>/rsvp/yes/<token>   and   /rsvp/no/<token>
// The page itself lives on the website, so send the person there (same path).
// Also works when the template button points at /api/rsvp/...
const rsvpRedirect = (req, res) => {
  const answer = String(req.params.answer || "").toLowerCase();
  const token = String(req.params.token || "").trim();
  if (!["yes", "no"].includes(answer) || !/^[a-f0-9]{32}$/i.test(token)) {
    return res.status(404).json({ success: false, message: "This link is not valid." });
  }
  const siteBase = String(process.env.PUBLIC_INVITE_URL_BASE || envOrigins[0] || "")
    .trim()
    .replace(/\/+$/, "");
  if (!siteBase) {
    return res.status(500).json({ success: false, message: "PUBLIC_INVITE_URL_BASE is not configured." });
  }
  return res.redirect(302, `${siteBase}/rsvp/${answer}/${token}`);
};
app.get("/rsvp/:answer/:token", rsvpRedirect);
app.get("/api/rsvp/:answer/:token", rsvpRedirect);

// Uploaded files (QR images, event banner, profile photos)
app.use("/uploads", express.static(UPLOAD_ROOT));
app.use("/api/uploads", express.static(UPLOAD_ROOT));
// Photos saved by the OTHER apps live in their own folders outside the project
// (e.g. /home/u599024663/parv_uploads). EXTRA_UPLOAD_DIRS (comma separated, in .env) lets this
// server show them too, so a Parv photo opens in every panel. A file that is not in one
// folder simply falls through to the next one.
String(process.env.EXTRA_UPLOAD_DIRS || "")
  .split(",")
  .map((dir) => dir.trim())
  .filter(Boolean)
  .forEach((dir) => {
    app.use("/uploads", express.static(dir));
    app.use("/api/uploads", express.static(dir));
  });


// ---------- 404 Handler ----------
app.use((req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

// ---------- Global Error Handler ----------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  let statusCode = err.statusCode || 500;
  let message = err.message || "Internal Server Error";

  if (err.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Invalid JSON in request body";
  }

  if (err.name === "MulterError") {
    statusCode = 400;
    message = err.code === "LIMIT_FILE_SIZE" ? "Uploaded file is too large." : err.message || "File upload failed";
  }

  if (err.name === "CastError") {
    statusCode = 400;
    message = `Invalid value for field: ${err.path}`;
  }

  if (err.name === "ValidationError") {
    statusCode = 400;
    message = Object.values(err.errors)
      .map((val) => val.message)
      .join(", ");
  }

  if (err.code === 11000) {
    statusCode = 400;
    const field = Object.keys(err.keyValue || {})[0];
    message = `${field ? field.charAt(0).toUpperCase() + field.slice(1) : "Field"} already exists`;
  }

  if (err.name === "JsonWebTokenError") {
    statusCode = 401;
    message = "Invalid token";
  }

  if (err.name === "TokenExpiredError") {
    statusCode = 401;
    message = "Token has expired";
  }

  if (!err.isOperational) {
    console.error(`[${req.method} ${req.originalUrl}]`, err.stack || err);
  }

  res.status(statusCode).json({ success: false, message });
});

module.exports = app;