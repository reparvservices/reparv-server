import { writePartnerIdentity } from "../../projectPartner/services/identityWrite.js";
import { partnerLookup, identityConflict, partnerMobile } from "../../projectPartner/services/partnerIdentity.js";
import { notifyPartnerRegistered } from "#utils/whatsappAdminChat.js";
import db from "#db";
import bcrypt from "bcryptjs";
import { uploadToS3 } from "#utils/imageUpload.js";
import sendEmail from "#utils/nodeMailer.js";
import { sendLoginCode } from "#utils/otpDelivery.js";
import moment from "moment";
import jwt from "jsonwebtoken";
import { markPartnerJoinLeadRegistered } from "../../frontend/services/partnerJoinLead.service.js";
export const add = async (req, res) => {
  try {
    const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");

    let {
      fullname,
      contact,
      email,
      username,
      intrest,
      refrence,
      state,
      city,
      pincode,
      experience,
      rerano,
      password,
    } = req.body;

    if (!fullname || !contact || !email || !intrest) {
      return res.status(400).json({ message: "Required fields missing" });
    }

    email = String(email).trim().toLowerCase();
    contact = partnerMobile(contact);
    if (!contact || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return res.status(400).json({ message: "Enter a valid email and mobile number." });
    if (!username || username.trim() === "") username = null;

    /* ---------------- Referral Code ---------------- */

    const createReferralCode = () => {
      const chars =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
      let code = "";
      for (let i = 0; i < 6; i++) {
        code += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      return "REF-" + code;
    };

    const generateUniqueReferralCode = () => {
      return new Promise((resolve, reject) => {
        const code = createReferralCode();

        db.query(
          "SELECT referral FROM projectpartner WHERE referral = ?",
          [code],
          (err, results) => {
            if (err) return reject(err);

            if (results.length > 0) {
              resolve(generateUniqueReferralCode());
            } else {
              resolve(code);
            }
          },
        );
      });
    };

    /* ---------------- Upload Business Logo ---------------- */

    const logoFiles = req.files?.["businessLogo"] || [];
    let businessLogo = null;

    if (logoFiles.length > 0) {
      businessLogo = await uploadToS3(logoFiles[0]);
    }

    /* ---------------- Duplicate Check ---------------- */

    const checkSql =
      "SELECT * FROM projectpartner WHERE contact=? OR LOWER(TRIM(email))=? OR username=?";

    db.query(checkSql, [contact, email, username], async (checkErr, rows) => {
      if (checkErr) {
        return res.status(500).json({
          message: "Database validation error",
          error: checkErr,
        });
      }

      if (rows.length > 0) {
        return res.status(409).json({ message: "Mobile number, email or username already registered." });
      }

      /* ---------------- Referral ---------------- */

      const referralCode = await generateUniqueReferralCode();

      /* ---------------- Password ---------------- */

      let hashedPassword = null;
      let loginstatus = "Inactive";

      if (password) {
        hashedPassword = await bcrypt.hash(password, 10);
        loginstatus = "Active";
      }

      /* ---------------- Insert ---------------- */

      const insertSql = `
        INSERT INTO projectpartner
        (fullname, contact, email, username, intrest, refrence, referral,
        state, city, pincode, experience, rerano, businessLogo,
        password, loginstatus, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      writePartnerIdentity(
        { email, contact },
        insertSql,
        [
          fullname,
          contact,
          email,
          username,
          intrest,
          refrence,
          referralCode,
          state,
          city,
          pincode,
          experience,
          rerano,
          businessLogo,
          hashedPassword,
          loginstatus,
          currentdate,
          currentdate,
        ],
        async (insertErr, result) => {
          if (insertErr?.code === "ER_DUP_ENTRY")
            return res.status(409).json({ message: "Email or mobile number already registered." });
          if (insertErr) {
            return res.status(500).json({
              message: "Insert error",
              error: insertErr,
            });
          }

          /* ---------------- Status Update ---------------- */

          db.query(
            "UPDATE projectpartner SET status='Active' WHERE id=?",
            [result.insertId],
            (updateErr) => {
              if (updateErr) {
                console.error("Status update error:", updateErr);
              }
            },
          );

          /* ---------------- Send Email ---------------- */

          if (password) {
            try {
              await sendEmail(
                email,
                username,
                password,
                "Project Partner",
                "https://projectpartner.reparv.in",
              );
            } catch (err) {
              console.log("Email error:", err);
            }
          }

          markPartnerJoinLeadRegistered(contact).catch((err) => {
            console.error("[register] markPartnerJoinLeadRegistered:", err.message);
          });

          void notifyPartnerRegistered("project", result.insertId);
          return res.status(201).json({
            message: "Project Partner Added Successfully",
            id: result.insertId,
          });
        },
      );
    });
  } catch (err) {
    console.error("Add Partner Error:", err);
    res.status(500).json({ message: "Server error", error: err });
  }
};
// Generate OTPccit
const generateOtp = () => {
  return Math.floor(100000 + Math.random() * 900000);
};

// ===============================
// SEND OTP
// ===============================

export const sendProjectPartnerOtp = async (req, res) => {
  const mobile = partnerMobile(req.body.mobile);

  if (!mobile) {
    return res.status(400).json({
      success: false,
      message: "Mobile number is required",
    });
  }

  const checkQuery = `${partnerLookup} WHERE p.contact = ? LIMIT 2`;

  db.query(checkQuery, [mobile], (err, result) => {
    if (err) {
      console.log("DB Error:", err);
      return res.status(500).json({ message: "Database error" });
    }

    if (result.length > 1 || result[0]?.shared_identity)
      return res.status(409).json({ success: false, message: identityConflict });
    if (result.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Mobile number not registered",
      });
    }

    const otp = generateOtp(); // no await needed

    const updateQuery = "UPDATE projectpartner SET otp = ? WHERE id = ? AND contact = ?";

    db.query(updateQuery, [otp, result[0].id, mobile], async (err, update) => {
      if (err || !update.affectedRows) {
        console.log("OTP Store Error:", err);
        return res.status(500).json({
          success: false,
          message: "Failed to store OTP",
        });
      }

      try {
        // 🔥 SEND OTP
        const delivery = await sendLoginCode(mobile, otp);

        if (!delivery.success) {
          return res.status(500).json({
            success: false,
            message: "OTP delivery failed",
            error: delivery.error,
          });
        }

        return res.status(200).json({
          success: true,
          message: "OTP sent successfully",
        });
      } catch (smsError) {
        console.log("SMS Error:", smsError);

        return res.status(500).json({
          success: false,
          message: "Failed to send OTP",
        });
      }
    });
  });
};

// ===============================
// VERIFY OTP
// ===============================

export const verifyProjectPartnerOtp = (req, res) => {
  const mobile = partnerMobile(req.body.mobile);
  const { otp } = req.body;

  if (!mobile || !/^\d{6}$/.test(String(otp)) || !["number","string"].includes(typeof otp)) {
    return res
      .status(400)
      .json({ success: false, message: "Mobile and OTP required" });
  }

  const query = `${partnerLookup} WHERE p.contact = ? AND p.otp = ? LIMIT 2`;

  db.query(query, [mobile, otp], (err, result) => {
    if (err) {
      return res
        .status(500)
        .json({ success: false, message: "Database error" });
    }

    if (result.length > 1 || result[0]?.shared_identity)
      return res.status(409).json({ success: false, message: identityConflict });
    if (result.length === 0) {
      return res.status(400).json({ success: false, message: "Invalid OTP" });
    }

    const user = result[0];

    const clearOtpQuery =
      "UPDATE projectpartner SET otp = NULL WHERE id = ? AND contact = ? AND otp = ?";

    db.query(clearOtpQuery, [user.id, mobile, otp], (err, update) => {
      if (err || !update.affectedRows)
        return res.status(401).json({ success: false, message: "Please request a new code." });

      //  Generate real JWT — same payload as login route
      const token = jwt.sign(
        {
          id: user.id,
          username: user.username,
          contact: user.contact,
          email: user.email,
          adharId: user.adharno,
          freeProjectPartner: user.freeProjectPartner,
        },
        process.env.JWT_SECRET,
        { expiresIn: "10d" },
      );

      //  Set same cookie as login route
      const cookieOptions = {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
        maxAge: 10 * 24 * 60 * 60 * 1000,
      };

      res.cookie("projectPartnerToken", token, cookieOptions);

      return res.status(200).json({
        success: true,
        message: "OTP verified successfully",
        token, //  real JWT now
        user: {
          id: user.id,
          username: user.username,
          userImage: user.userimage,
          email: user.email,
          name: user.fullname,
          contact: user.contact,
          adharId: user.adharno,
          freeProjectPartner: user.freeProjectPartner,
          role: "Project Partner",
        },
      });
    });
  });
};

