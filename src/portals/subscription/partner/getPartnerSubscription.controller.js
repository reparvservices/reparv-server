import db from "#db";
import moment from "moment-timezone";
import {
  isPartnerSubscriptionAccessActive,
  pickCurrentSubscription,
} from "../utils/subscriptionAccess.js";
import { hasPartnerConsumedTrial } from "../utils/partnerTrialConsumed.js";
import { withLocalTrial } from "../utils/localTrials.js";
import { getPlanFeatureNames, isAllFeaturePlan } from "../utils/partnerFeatures.js";

const formatStatus = (s) =>
  s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s;

/**
 * Express handler factory: current `user_subscriptions` row for a partner role (with plan join).
 * @param {string} role — `sales` | `territory` | `project` | `onboarding`
 */
export const buildPartnerSubscriptionHandler =
  (role) =>
  (req, res) => {
    const { userId } = req.params;

    const sql = `
      SELECT us.*, sp.duration, sp.plan_name, sp.price, sp.billing_cycle, sp.plan_type
      FROM user_subscriptions us
      LEFT JOIN subscription_plans sp ON sp.id = us.plan_id
      WHERE us.user_id = ? AND us.role = ?
      ORDER BY COALESCE(us.updated_at, us.created_at) DESC, us.id DESC
    `;

    db.query(sql, [userId, role], async (err, rows) => {
      if (err) {
        console.error("DB Error:", err);
        return res.status(500).json({ success: false, message: "Server error" });
      }

      let trialUsed = false;
      try {
        rows = withLocalTrial(rows, userId, role);
        trialUsed = await hasPartnerConsumedTrial(userId, role);
      } catch (trialErr) {
        console.warn("hasPartnerConsumedTrial:", trialErr?.message || trialErr);
      }

      if (!rows.length) {
        return res.json({
          success: true,
          active: false,
          trial_used: trialUsed,
          features: [],
          all_features: false,
          message: "No subscription found",
        });
      }

      let sub = pickCurrentSubscription(rows);
      const statusLower = String(sub.status || "").toLowerCase();
      const planTypeTrial = String(sub.plan_type || "").toLowerCase() === "trial";
      const trialEnded =
        (statusLower === "trial" || planTypeTrial) &&
        sub.end_date &&
        new Date(sub.end_date) < new Date();

      if (trialEnded) {
        if (!sub.local_trial && process.env.READ_ONLY_DB !== "true") db.query(
          `UPDATE user_subscriptions SET status = 'expired', updated_at = NOW() WHERE id = ?`,
          [sub.id],
          () => {},
        );
        sub = { ...sub, status: "expired" };
        trialUsed = true;
      }

      const active = isPartnerSubscriptionAccessActive(sub);

      // Features unlocked in the partner panel (lowercased names). Every plan
      // that currently grants access counts, the same rule the server uses to
      // allow or block actions (requireActivePartnerSubscription), so the
      // panel/app locks always match what the server allows.
      const grantingRows = active
        ? rows.filter(
            (row) =>
              !(trialEnded && row.id === sub.id) &&
              isPartnerSubscriptionAccessActive(row),
          )
        : [];
      const allFeatures = grantingRows.some((row) => isAllFeaturePlan(row.plan_type));
      let features = [];
      if (active && !allFeatures) {
        try {
          features = [...(await getPlanFeatureNames(grantingRows.map((row) => row.plan_id)))];
        } catch (featErr) {
          console.warn("getPlanFeatureNames:", featErr?.message || featErr);
        }
      }
      const isTrialPlan =
        statusLower === "trial" ||
        String(sub.plan_type || "").toLowerCase() === "trial";

      const planDuration = isTrialPlan
        ? `${sub.duration} Day${Number(sub.duration) > 1 ? "s" : ""}`
        : sub.billing_cycle === "yearly"
          ? `${sub.duration} Year${Number(sub.duration) > 1 ? "s" : ""}`
          : `${sub.duration} Month${Number(sub.duration) > 1 ? "s" : ""}`;

      return res.json({
        success: true,
        active,
        ...(sub.local_trial && { local_trial: true }),
        trial_used: trialUsed,
        plan: sub.duration,
        plan_id: sub.plan_id,
        plan_name: sub.plan_name,
        planDuration,
        billing_cycle: sub.billing_cycle,
        amount: sub.final_amount,
        start_date: sub.start_date
          ? moment.utc(sub.start_date).tz("Asia/Kolkata").format("DD MMM YYYY | hh:mm A")
          : null,
        end_date: sub.end_date
          ? moment.utc(sub.end_date).tz("Asia/Kolkata").format("DD MMM YYYY | hh:mm A")
          : null,
        next_billing_date: sub.next_billing_date
          ? moment.utc(sub.next_billing_date).tz("Asia/Kolkata").format("DD MMM YYYY | hh:mm A")
          : null,
        status: formatStatus(sub.status),
        razorpay_subscription_id: sub.razorpay_subscription_id,
        plan_type: sub.plan_type || null,
        features,
        all_features: allFeatures,
      });
    });
  };

/** @deprecated Use `buildPartnerSubscriptionHandler`. */
export const createGetUserSubscription = buildPartnerSubscriptionHandler;
