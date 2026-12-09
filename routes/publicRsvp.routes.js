const express = require("express");
const router = express.Router();

const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const publicRateLimit = require("../middlewares/publicRateLimit.middleware");
const runService = require("../services/runRegistration.service");

// Limit per link (token), not per IP: many people share one venue wifi / mobile network.
const limiter = publicRateLimit({
  windowMs: 60 * 60 * 1000,
  max: 60,
  keyGenerator: (req) => `rsvp:${req.params.token}`,
});

const loadInfo = async (token) => {
  const info = await runService.getRunRsvpByToken(token);
  if (!info) throw new AppError("This link is not valid.", 404);
  return info;
};

router.get(
  "/:token",
  limiter,
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, data: await loadInfo(req.params.token) });
  })
);

// body: { response: "yes" | "no" }   (calling again with the other value changes the answer)
router.post(
  "/:token",
  limiter,
  asyncHandler(async (req, res) => {
    const answer = String(req.body?.response || "").trim().toLowerCase();
    if (!["yes", "no"].includes(answer)) throw new AppError("Please choose Yes or No.", 400);

    const info = await loadInfo(req.params.token);
    if (info.event.isOver) throw new AppError("This event has already taken place.", 410);

    const data = await runService.saveRunRsvp(req.params.token, answer, info);
    res.status(200).json({
      success: true,
      message: data.status === "yes" ? "Your attendance has been confirmed." : "Your response has been recorded.",
      data,
    });
  })
);

module.exports = router;
