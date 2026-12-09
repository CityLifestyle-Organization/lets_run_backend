const express = require("express");
const router = express.Router();

const { protect } = require("../middlewares/auth.middleware");
const authorize = require("../middlewares/authorize.middleware");
const qrController = require("../controllers/qr.controller");
const { verifyQrValidation, checkInQrValidation, validate } = require("../validators/qr.validation");

// Admin: always. Scan-only user ("checker"): only with the "QR Pass" permission.
const canScan = authorize("admin", "checker", { permission: "QR Pass" });

router.post("/verify", protect, canScan, verifyQrValidation, validate, qrController.verifyQr);
router.post("/check-in", protect, canScan, checkInQrValidation, validate, qrController.checkInQr);
router.post("/undo-check-in", protect, canScan, checkInQrValidation, validate, qrController.undoCheckInQr);

module.exports = router;
