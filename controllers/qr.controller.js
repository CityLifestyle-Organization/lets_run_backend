const qrService = require("../services/qr.service");

const verifyQr = async (req, res, next) => {
  try {
    const result = await qrService.verifyQr({ qrToken: req.body.qrToken });
    return res.status(200).json({ success: true, message: "QR verified successfully", data: result });
  } catch (error) {
    next(error);
  }
};

const checkInQr = async (req, res, next) => {
  try {
    const result = await qrService.checkInQr({ qrToken: req.body.qrToken, scannedBy: req.user._id });
    return res.status(200).json({ success: true, message: "Ticket checked in successfully.", data: result });
  } catch (error) {
    next(error);
  }
};

const undoCheckInQr = async (req, res, next) => {
  try {
    const result = await qrService.undoCheckInQr({ qrToken: req.body.qrToken });
    return res.status(200).json({
      success: true,
      message: "Entry reverted. You can scan again.",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = { verifyQr, checkInQr, undoCheckInQr };
