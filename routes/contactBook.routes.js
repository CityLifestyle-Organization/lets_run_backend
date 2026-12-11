const express = require("express");
const router = express.Router();

const { protect } = require("../middlewares/auth.middleware");
const authorize = require("../middlewares/authorize.middleware");
const asyncHandler = require("../utils/asyncHandler");
const contactBookService = require("../services/contactBook.service");

// Contact Book (admin only). Filled automatically when somebody registers.
router.use(protect);
const adminOnly = authorize("admin");

// list  ?page&limit&search
router.get(
  "/",
  adminOnly,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await contactBookService.listContacts(req.query) });
  })
);

// Excel of the current search
router.get(
  "/export",
  adminOnly,
  asyncHandler(async (req, res) => {
    await contactBookService.exportContacts(req.query, res);
  })
);

// Edit { name?, email? }
router.put(
  "/:id",
  adminOnly,
  asyncHandler(async (req, res) => {
    res.json({ success: true, message: "Updated.", data: await contactBookService.updateContact(req.params.id, req.body) });
  })
);

// Delete { ids: [...] }
router.post(
  "/bulk-delete",
  adminOnly,
  asyncHandler(async (req, res) => {
    const { deleted } = await contactBookService.deleteContacts(req.body?.ids);
    res.json({ success: true, message: `${deleted} ${deleted === 1 ? "contact" : "contacts"} deleted.`, data: { deleted } });
  })
);

module.exports = router;
