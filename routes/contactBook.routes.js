const express = require("express");
const router = express.Router();

const { protect } = require("../middlewares/auth.middleware");
const authorize = require("../middlewares/authorize.middleware");
const upload = require("../middlewares/upload.middleware");
const asyncHandler = require("../utils/asyncHandler");
const contactBookService = require("../services/contactBook.service");

// Contact Book (admin only). Filled automatically when somebody registers;
// an admin can also add / edit / delete contacts by hand.
router.use(protect);
const adminOnly = authorize("admin");

// Profile photo + spouse profile photo (Add / Edit form). Every image is
// re-encoded to WEBP on save, same as the City Lifestyle Contact Book.
const photoUpload = upload.largeImageUpload.fields([
  { name: "profileImage", maxCount: 1 },
  { name: "spouseProfileImage", maxCount: 1 },
]);

// With a photo the form arrives as multipart/form-data, where `references`
// can only be a JSON string - turn it back into an array.
const parseFormData = (req, res, next) => {
  if (req.body && typeof req.body.references === "string") {
    try {
      const parsed = JSON.parse(req.body.references);
      req.body.references = Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      req.body.references = [];
    }
  }
  next();
};

// list  ?page&limit&search&status&sortBy&sortOrder
router.get(
  "/",
  adminOnly,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await contactBookService.listContacts(req.query) });
  })
);

// Options for the Company Category / Reference filters
router.get(
  "/filters",
  adminOnly,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await contactBookService.getFilterOptions() });
  })
);

// Excel of the current filters (or only the ticked rows: ?ids=a,b,c)
router.get(
  "/export",
  adminOnly,
  asyncHandler(async (req, res) => {
    await contactBookService.exportContacts(req.query, res);
  })
);

// Delete { ids: [...] }
//   Let's Run-only contact        -> deleted
//   City Lifestyle + Let's Run    -> only the "Let's Run" tag is removed
//   City Lifestyle-only contact   -> kept (delete it in City Lifestyle)
router.post(
  "/bulk-delete",
  adminOnly,
  asyncHandler(async (req, res) => {
    const { deleted, detached, skipped } = await contactBookService.deleteContacts(req.body?.ids);
    const parts = [];
    if (deleted) parts.push(`${deleted} ${deleted === 1 ? "contact" : "contacts"} deleted`);
    if (detached) parts.push(`${detached} kept as City Lifestyle (Let's Run tag removed)`);
    if (skipped) parts.push(`${skipped} City Lifestyle ${skipped === 1 ? "contact was" : "contacts were"} not deleted - delete in City Lifestyle`);
    res.json({
      success: true,
      message: (parts.join(". ") || "Nothing deleted") + ".",
      data: { deleted, detached, skipped },
    });
  })
);

// Import .xlsx / .csv   multipart: file + tag ("cl" = City Lifestyle, "lr" = Let's Run)
router.post(
  "/import",
  adminOnly,
  upload.spreadsheetUpload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "Please choose a .csv or .xlsx file." });
    }
    const data = await contactBookService.importContacts(req.file.buffer, req.file.originalname, req.body?.tag, req.user?._id);
    res.json({
      success: true,
      message: `${data.added} added, ${data.merged} merged, ${data.skipped} skipped (${data.tagLabel}).`,
      data,
    });
  })
);

// Copy the City Lifestyle Contact Book in now (full check: removed contacts lose the tag)
router.post(
  "/sync-city-lifestyle",
  adminOnly,
  asyncHandler(async (req, res) => {
    const data = await contactBookService.syncFromCityLifestyle({ full: true });
    if (data.skipped === "not-configured") {
      return res.status(400).json({
        success: false,
        message: "City Lifestyle database is not connected. Add CITY_LIFESTYLE_MONGO_URI to the .env and restart.",
      });
    }
    res.json({
      success: true,
      message: `City Lifestyle synced: ${data.created} new, ${data.merged} updated, ${data.detached} removed.`,
      data,
    });
  })
);

// Add one contact by hand
router.post(
  "/",
  adminOnly,
  photoUpload,
  parseFormData,
  asyncHandler(async (req, res) => {
    const data = await contactBookService.createContact(req.body, req.user?._id, req.files);
    res.status(201).json({ success: true, message: "Contact added successfully", data });
  })
);

// Edit
router.put(
  "/:id",
  adminOnly,
  photoUpload,
  parseFormData,
  asyncHandler(async (req, res) => {
    const data = await contactBookService.updateContact(req.params.id, req.body, req.files);
    res.json({ success: true, message: "Contact updated successfully", data });
  })
);

module.exports = router;
