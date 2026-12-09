const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const path = require("path");

const app = express();

// Behind IIS / nginx / a load balancer the real visitor IP is in X-Forwarded-For.
app.set("trust proxy", 1);

// ---------- CORS ----------
// Allowed websites come from .env (CORS_ORIGINS, comma separated), so a new
// subdomain never needs a code change. The Android app (Capacitor) origins and
// the local dev addresses are always allowed.
const envOrigins = String(process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);

const builtInOrigins = [
  "http://localhost:5174",
  "http://127.0.0.1:5174",
  "https://localhost",
  "http://localhost",
  "capacitor://localhost",
];

const allowedOrigins = new Set([...envOrigins, ...builtInOrigins]);

const corsOptions = {
  origin(origin, callback) {
    // No Origin header = server-to-server / curl / same origin: allow.
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(null, false);
  },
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
app.use("/api/health", require("./routes/health.routes"));

// login / profile / forgot password  (admin + scan-only users)
app.use("/api/auth", require("./routes/auth.routes"));
app.use("/api/users", require("./routes/user.routes"));
app.use("/api/admin", require("./routes/admin.routes"));
app.use("/api/roles", require("./routes/role.routes"));

// events of Let's Run
app.use("/api/events", require("./routes/event.routes"));

// Run Report (admin)
app.use("/api/run-registrations", require("./routes/runRegistration.routes"));

// Gate scanner (admin + scan-only users)
app.use("/api/qr", require("./routes/qr.routes"));

// Open / Close registration switch
app.use("/api/form-switches", require("./routes/formSwitch.routes"));

// Public (no login)
app.use("/api/public/lets-run", require("./routes/publicLetsRun.routes"));
app.use("/api/public/run-registration", require("./routes/publicRunRegistration.routes"));
app.use("/api/public/invitation", require("./routes/publicInvitation.routes"));
app.use("/api/public/rsvp", require("./routes/publicRsvp.routes"));

// Uploaded images (event banner, QR images, profile photos)
app.use("/uploads", express.static(path.join(__dirname, "uploads")));
// Same folder under /api too (some hosts answer /uploads themselves).
app.use("/api/uploads", express.static(path.join(__dirname, "uploads")));

// ---------- 404 ----------
app.use((req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

// ---------- Global error handler ----------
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
    message = Object.values(err.errors).map((val) => val.message).join(", ");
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
