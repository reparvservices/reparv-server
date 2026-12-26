import express from "express";
import multer from "multer";
import {
  updateAgent,
  listConversations,
  getMessages,
  sendMessage,
  markSeen,
  downloadMedia,
} from "../controllers/whatsappChatController.js";

const router = express.Router();

router.post("/agent", updateAgent);
router.get("/conversations", listConversations);
router.get("/messages", getMessages);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 3, fieldSize: 8192 },
}).single("attachment");

router.post(
  "/send",
  (req, res, next) => {
    if (!req.is("multipart/form-data")) return next();
    upload(req, res, (err) => {
      if (err || !req.file)
        return res
          .status(400)
          .json({ message: "Choose a single image or PDF up to 5 MB." });
      next();
    });
  },
  sendMessage
);
router.post("/seen", markSeen);
router.get("/media/:id", downloadMedia);

export default router;
