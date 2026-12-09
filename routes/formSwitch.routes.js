const express = require("express");
const router = express.Router();

const { protect } = require("../middlewares/auth.middleware");
const authorize = require("../middlewares/authorize.middleware");
const asyncHandler = require("../utils/asyncHandler");
const formSwitch = require("../utils/formSwitch");

router.use(protect);

// GET /api/form-switches  ->  { letsRun: { open: true|false } }
router.get(
  "/",
  authorize("admin"),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await formSwitch.getAllSwitches() });
  })
);

// PUT /api/form-switches/letsRun   body: { open: true|false }
router.put(
  "/:name",
  authorize("admin"),
  asyncHandler(async (req, res) => {
    const open = req.body?.open === true;
    await formSwitch.setFormOpen(req.params.name, open, req.user?._id || req.user?.id);
    res.json({
      success: true,
      message: open ? "Form is now open." : "Form is now closed.",
      data: await formSwitch.getAllSwitches(),
    });
  })
);

module.exports = router;
