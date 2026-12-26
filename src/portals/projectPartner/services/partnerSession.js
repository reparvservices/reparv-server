import jwt from "jsonwebtoken";

export function issuePartnerSession(req, res, user, extra = {}) {
  // Generate JWT Token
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
    {
      expiresIn: "10d",
    }
  );

  // Ensure session middleware is active
  if (!req.session) {
    return res
      .status(500)
      .json({ message: "Session middleware is not configured properly." });
  }

  req.session.user = {
    id: user.id,
    username: user.username,
    userImage: user.userimage,
    email: user.email,
    name: user.fullname,
    contact: user.contact,
    adharId: user.adharno,
    freeProjectPartner: user.freeProjectPartner,
    role: "Project Partner",
  };

  // Set Secure Cookie in Production
  const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    maxAge: 10 * 24 * 60 * 60 * 1000,
  };

  res.cookie("projectPartnerToken", token, cookieOptions);

  return res.json({
    ...extra,
    message: "Login successful",
    token,
    user: req.session.user,
  });
}
