const FormSetting = require("../models/formSetting.model");
const AppError = require("./AppError");

// The admin can open / close the public forms from the Run Report page.
// Only the Let's Run form lives in this backend.
// No row saved yet = the default below (.env LETS_RUN_FORM_OPEN=true opens it).
const FORMS = {
  letsRun: {
    key: "letsRunForm",
    defaultOpen: () => String(process.env.LETS_RUN_FORM_OPEN || "").trim().toLowerCase() === "true",
  },
};

const formOf = (name) => {
  const form = FORMS[name];
  if (!form) throw new AppError("Unknown form.", 400);
  return form;
};

const isFormOpen = async (name) => {
  const form = formOf(name);
  const row = await FormSetting.findOne({ key: form.key }).lean();
  return row ? row.open === true : form.defaultOpen();
};

const setFormOpen = async (name, open, adminId = null) => {
  const form = formOf(name);
  await FormSetting.updateOne(
    { key: form.key },
    { $set: { open: open === true, updatedBy: adminId || null } },
    { upsert: true }
  );
  return open === true;
};

const getAllSwitches = async () => {
  const result = {};
  for (const name of Object.keys(FORMS)) result[name] = { open: await isFormOpen(name) };
  return result;
};

module.exports = { isFormOpen, setFormOpen, getAllSwitches, FORM_NAMES: Object.keys(FORMS) };
