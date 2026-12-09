// Gate scanner of Let's Run. Only Let's Run passes exist in this backend, so
// every scan goes straight to the run registration code
// (services/runRegistration.service.js: verifyRunQr / checkInRunQr / undoRunCheckIn).
const AppError = require("../utils/AppError");
const runRegistrationService = require("./runRegistration.service");

const ensureRunQr = async (qrToken) => {
  if (!(await runRegistrationService.isRunQr(qrToken))) {
    throw new AppError("QR ticket not found.", 404);
  }
};

// Look at the pass, nothing is changed.
const verifyQr = async ({ qrToken }) => {
  await ensureRunQr(qrToken);
  return runRegistrationService.verifyRunQr(qrToken);
};

// Let the person in (atomic - the same QR can never be accepted twice).
const checkInQr = async ({ qrToken, scannedBy }) => {
  await ensureRunQr(qrToken);
  return runRegistrationService.checkInRunQr(qrToken, scannedBy);
};

// Scanned by mistake: put the person back to "not scanned".
const undoCheckInQr = async ({ qrToken }) => {
  await ensureRunQr(qrToken);
  return runRegistrationService.undoRunCheckIn(qrToken);
};

module.exports = { verifyQr, checkInQr, undoCheckInQr };
