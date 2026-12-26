import { partnerLookup, identityConflict } from "../services/partnerIdentity.js";
import { issuePartnerSession } from "../services/partnerSession.js";
import express from "express";
import { loginRateLimit } from "../../../core/middleware/loginRateLimit.js";
import bcrypt from "bcryptjs";
import db from "#db";
import sendForgotPasswordMail from "#utils/sendForgotPasswordMail.js";

const router = express.Router();

// User Login Route (Supports Email or Username)
router.post("/login", loginRateLimit, async (req, res) => {
  try {
    const { emailOrUsername, password } = req.body;

    if (typeof emailOrUsername !== "string" || !emailOrUsername.trim() || !password) {
      return res.status(400).json({ message: "All fields are required" });
    }

    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ message: "Server misconfiguration: JWT secret is missing." });
    }

    // Query for both email and username
    const user = await new Promise((resolve, reject) => {
      db.query(
        `${partnerLookup} WHERE p.username = ? OR LOWER(TRIM(p.email)) = ? LIMIT 2`,
        [emailOrUsername.trim(), emailOrUsername.trim().toLowerCase()],
        (err, results) => {
          if (err) {
            console.error("Database Error:", err);
            return reject(new Error("Database error"));
          }
          if (results.length > 1 || results[0]?.shared_identity) {
            return reject({ status: 409, message: identityConflict });
          }
          if (!results.length || results[0].loginstatus !== "Active") {
            return reject({ status: 401, message: "Invalid Email | Username" });
          }
          resolve(results[0]);
        }
      );
    });

    // Verify Password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ message: "Wrong Password try again" });
    }

    return issuePartnerSession(req, res, user);
  } catch (error) {
    console.error("Login Error:", error);
    return res.status(error.status || 500).json({ message: error.message || "Internal server error" });
  }
});

// Get Current User's Session Data
router.get("/session-data", (req, res) => {
  if (req.session && req.session.user) {
    res.json({ message: "Session Active", user: req.session.user });
  } else {
    res.status(401).json({ message: "No active session" });
  }
});

// Logout Route
router.post("/logout", (req, res) => {
  res.clearCookie("projectPartnerToken", { 
    httpOnly: true, 
    secure: process.env.NODE_ENV === "production", 
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
  });

  if (req.session) {
    req.session.destroy((err) => {
      if (err) {
        console.error("Logout Error:", err);
        return res.status(500).json({ message: "Logout failed" });
      }
      return res.json({ message: "Logout successful" });
    });
  } else {
    return res.json({ message: "Logout successful" });
  }
});

// Get Password
router.post("/login/forgot-password", loginRateLimit, async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();

    // Email required
    if (!email) {
      return res.status(400).json({ message: "Email is required" });
    }

    // Email regex validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({ message: "Invalid email format" });
    }

    // Fetch user
    const user = await new Promise((resolve, reject) => {
      db.query(
        `${partnerLookup} WHERE LOWER(TRIM(p.email)) = ? LIMIT 2`,
        [email],
        (err, results) => {
          if (err) {
            //reject({ status: 500, message: "Database error" });
            reject({
              status: 500,
              message: err.message,
              code: err.code,
            });
          } else if (results.length > 1 || results[0]?.shared_identity) {
            reject({ status: 409, message: identityConflict });
          } else if (results.length === 0) {
            reject({
              status: 404,
              message: "Account not found with this email",
            });
          } else {
            resolve(results[0]);
          }
        }
      );
    });

    // Generate random password
    const generatePassword = () => {
      const chars =
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*()";
      let password = "";
      for (let i = 0; i < 8; i++) {
        password += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      return password;
    };

    const newPassword = generatePassword();

    // Hash password
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // Update password in DB (awaited)
    await new Promise((resolve, reject) => {
      db.query(
        "UPDATE projectpartner SET password = ? WHERE id = ? AND LOWER(TRIM(email)) = ?",
        [hashedPassword, user.id, email],
        (err, result) => {
          if (err || !result.affectedRows) {
            reject({ status: 500, message: "Password update failed" });
          } else {
            resolve(result);
          }
        }
      );
    });

    // Send password email (pass password)
    await sendForgotPasswordMail(email, {
      ...user,
      password: newPassword,
    });

    // Success response
    return res.status(200).json({
      message: "New password sent successfully on your email",
    });
  } catch (error) {
    console.error("Password Generation Failed:", error);
    return res
      .status(error.status || 500)
      .json({ message: error.message || "Internal server error" });
  }
});

export default router;