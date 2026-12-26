import express from "express";
import { loginRateLimit } from "../../../core/middleware/loginRateLimit.js";
import { googleConfig, googlePartner } from "../controllers/googlePartner.js";
import {
  addMessage,
  getAllProperties,
  getCities,
  getHotDealProperties,
  getPremiumProperties,
  getProjectPartnerByContact,
  getTrustedBuildersPageData,
} from "../controllers/projectPartnerController.js";
import {
  completePartnerJoinLead,
  listingProfile,
  getPartnerJoinLead,
  sendPartnerJoinLeadOtp,
} from "../controllers/partnerJoinLead.controller.js";

const router = express.Router();

router.get("/trusted-builders/:city", getTrustedBuildersPageData);
router.get("/get/:contact", getProjectPartnerByContact);
router.get("/cities/:id", getCities);
router.post("/all-properties", getAllProperties);
router.post("/hot-deal-properties", getHotDealProperties);
router.post("/premium-properties", getPremiumProperties);
router.post("/message/add/:id", addMessage);
router.get("/join-lead/google-config", googleConfig);
router.post("/join-lead/google", loginRateLimit, googlePartner);
router.post("/join-lead/listing-profile", listingProfile);
router.post("/join-lead/send-otp", sendPartnerJoinLeadOtp);
router.post("/join-lead/complete", completePartnerJoinLead);
router.get("/join-lead/:token", getPartnerJoinLead);

export default router;
