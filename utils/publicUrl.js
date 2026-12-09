// ONE place that decides the website address put inside WhatsApp / email links
// (/ticket?qr=<id>, /run/<token>).
//
// Normal case  : PUBLIC_INVITE_URL_BASE (or PUBLIC_FRONTEND_URL) from .env.
// Safety net   : if that address is localhost / 127.0.0.1 / a LAN IP (a local
//                .env), customers can never open it. Then the first real
//                (non-local) website in CORS_ORIGINS is used instead, so a link
//                sent to a customer always points to the live site.
// Nothing real : localhost is used only if there is nothing else (pure local test).
const AppError = require("./AppError");

const clean = (value) => String(value || "").trim().replace(/\/+$/, "");

const isLocalAddress = (url) => {
  try {
    const { hostname } = new URL(url);
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "0.0.0.0" ||
      hostname.endsWith(".local") ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
    );
  } catch (error) {
    return false;
  }
};

const getPublicBaseUrl = () => {
  const configured = clean(process.env.PUBLIC_INVITE_URL_BASE || process.env.PUBLIC_FRONTEND_URL);

  if (configured && !isLocalAddress(configured)) return configured;

  const live = String(process.env.CORS_ORIGINS || "")
    .split(",")
    .map(clean)
    .find((origin) => /^https:\/\//i.test(origin) && !isLocalAddress(origin));

  if (live) {
    if (configured) {
      console.warn(
        `[publicUrl] PUBLIC_INVITE_URL_BASE (${configured}) is a local address - using ${live} for links sent to customers. Set PUBLIC_INVITE_URL_BASE to the live website in .env.`
      );
    }
    return live;
  }

  if (!configured) {
    throw new AppError(
      "PUBLIC_INVITE_URL_BASE (or PUBLIC_FRONTEND_URL) is not configured. Cannot build the public link.",
      500
    );
  }
  return configured;
};

module.exports = { getPublicBaseUrl, isLocalAddress };
