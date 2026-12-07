import express from "express";
import {
  requireProjectPartner,
  requireSameProjectPartner,
} from "../../../core/middleware/verifyToken.js";
import {
  getAll,
  getProjectPartner,
  resetPassword,
  sendOtp,
  updateOneSignalId,
  verifyOtp,
} from "../controllers/userController.js";

const router = express.Router();

// Public: partner logo list for the website (only id, name, logo)
router.get("/", getAll);

// Everything below needs a logged-in project partner
router.use(requireProjectPartner);
router.get("/:city", getProjectPartner);
router.put("/changepassword", resetPassword);
router.get("/send-otp/:id", sendOtp);
router.post("/verify-otp", verifyOtp);
router.post("/reset-password", resetPassword);
router.put("/update-onesignal/:id", requireSameProjectPartner, updateOneSignalId);
export default router;
