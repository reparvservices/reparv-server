import { sendAuthOtpTemplate } from "./whatsappAdminChat.js";
import { sendOtpSMS } from "./sendOtpSMS.js";

// Use the same code for the fallback. Never generate a second login challenge.
export async function sendLoginCode(phone, otp) {
  const useWhatsApp =
    process.env.OTP_VIA_WHATSAPP !== "0" &&
    process.env.WHATSAPP_PHONE_NUMBER_ID &&
    process.env.WHATSAPP_ACCESS_TOKEN;
  if (useWhatsApp) {
    try {
      await sendAuthOtpTemplate({ toDigits: phone, otp });
      return {
        success: true,
        channel: "whatsapp",
        message: "OTP sent to your WhatsApp",
      };
    } catch (err) {
      console.warn(
        "WhatsApp OTP unavailable, trying SMS",
        err.metaCode || err.code
      );
    }
  }
  try {
    await sendOtpSMS(phone, otp);
    return { success: true, channel: "sms", message: "OTP sent via SMS" };
  } catch {
    throw new Error("Could not send verification code. Please try again.");
  }
}
