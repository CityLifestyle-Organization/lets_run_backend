const express = require("express");
const router = express.Router();

const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const runService = require("../services/runRegistration.service");

// Public (no login) - opened from the pass link in the WhatsApp message (/ticket?qr=<invitationId>).
router.get(
  "/:invitationId",
  asyncHandler(async (req, res) => {
    const id = String(req.params.invitationId || "").trim();
    if (!/^\d{8}$/.test(id)) throw new AppError("Invitation not found.", 404);

    const data = await runService.getRunInvitation(id);
    if (!data) throw new AppError("Invitation not found.", 404);

    res.status(200).json({ success: true, data });
  })
);

module.exports = router;
