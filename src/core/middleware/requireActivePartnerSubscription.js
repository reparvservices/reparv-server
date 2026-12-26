import dbPromise from "#db/promise";
import { readProjectPartner } from "./verifyToken.js";
import { isTrustedIOSAppRequest } from "./iosAppRequest.js";
import { withLocalTrial } from "../../portals/subscription/utils/localTrials.js";
import { isPartnerSubscriptionAccessActive } from "../../portals/subscription/utils/subscriptionAccess.js";
import {
  requiredFeatureForApi,
  getPlanFeatureNames,
  isAllFeaturePlan,
  planHasFeature,
} from "../../portals/subscription/utils/partnerFeatures.js";

const EXEMPT_PREFIXES = [
  "/project-partner/login",
  "/project-partner/logout",
  "/project-partner/subscription",
  "/project-partner/profile",
  "/sales/login",
  "/sales/logout",
  "/sales/subscription",
  "/territory-partner/login",
  "/territory-partner/logout",
  "/territory-partner/subscription",
  // Mobile apps: sign-in, OTP, password, profile and buying a plan stay open
  "/projectpartner/auth",
  "/projectpartner/subscription",
  "/projectpartner/profile",
  "/salesapp/api",
  "/salesapp/subscription",
  "/territoryapp/auth",
  "/territoryapp/subscription",
];

const GATED_PREFIXES = [
  // Web partner panels
  "/project-partner/",
  "/sales/",
  "/territory-partner/",
  // Mobile partner apps
  "/projectpartner/",
  "/salesapp/",
  "/territoryapp/",
];

/**
 * Admin endpoints a project partner may call for their own team/properties
 * (allowed in adminAccess.js). Gated only when the caller is a project partner;
 * admins and the public sign-up forms (/admin/.../add) pass straight through.
 */
const PARTNER_ADMIN_PREFIXES = [
  "/admin/salespersons/",
  "/admin/territorypartner/",
  "/admin/properties/",
];

/** Safe read methods — allow browse without subscription (feature-lock UX). */
const BROWSE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function resolvePartner(req) {
  if (req.projectPartnerUser?.id) {
    return { userId: req.projectPartnerUser.id, role: "project" };
  }
  if (req.salesUser?.id) {
    return { userId: req.salesUser.id, role: "sales" };
  }
  if (req.territoryUser?.id) {
    return { userId: req.territoryUser.id, role: "territory" };
  }
  return null;
}

/**
 * Rows that currently grant access. Any such row counts; a newer pending
 * checkout row must not lock out a partner who already has an active plan.
 */
async function activeSubscriptionRows(userId, role) {
  const [rows] = await dbPromise.query(
    `SELECT us.status, us.end_date, us.plan_id, sp.plan_type
     FROM user_subscriptions us
     LEFT JOIN subscription_plans sp ON sp.id = us.plan_id
     WHERE us.user_id = ? AND us.role = ?`,
    [userId, role],
  );
  return withLocalTrial(rows, userId, role).filter(isPartnerSubscriptionAccessActive);
}

/**
 * A sales partner created by a project partner works under that partner's plan and has no
 * subscription of their own: their access follows the project partner's active plan.
 * A sales partner with no project partner (one who buys their own plan) is checked on their own.
 */
async function accessRowsFor(partner, req) {
  const own = await activeSubscriptionRows(partner.userId, partner.role);
  if (own.length || partner.role !== "sales") return own;
  const projectPartnerId = Number(req.salesUser?.projectpartnerid);
  if (!Number.isInteger(projectPartnerId) || projectPartnerId < 1) return own;
  return activeSubscriptionRows(projectPartnerId, "project");
}

/** Does one of the partner's active plans include this feature? */
async function activePlansIncludeFeature(activeRows, feature) {
  if (activeRows.some((row) => isAllFeaturePlan(row.plan_type))) return true;
  const features = await getPlanFeatureNames(activeRows.map((row) => row.plan_id));
  return planHasFeature(features, feature);
}

/**
 * After verifyToken: block partner panel APIs without active subscription.
 */
export async function requireActivePartnerSubscription(req, res, next) {
  try {
    // originalUrl keeps the full path when used on a router
    const path = (req.originalUrl || req.path || "").split("?")[0];

    const isPartnerAdminCall = PARTNER_ADMIN_PREFIXES.some((p) => path.startsWith(p));
    if (isPartnerAdminCall) {
      if (req.adminUser || !req.projectPartnerUser?.id) return next();
    } else if (!GATED_PREFIXES.some((p) => path.startsWith(p))) {
      return next();
    }
    if (EXEMPT_PREFIXES.some((p) => path.startsWith(p))) {
      return next();
    }

    // App routes on the public list skip verifyToken, so read the login here
    if (!req.projectPartnerUser && /^\/project-?partner\//.test(path)) {
      req.projectPartnerUser = readProjectPartner(req) || undefined;
    }

    const partner = resolvePartner(req);
    if (!partner) {
      return next();
    }

    // App Store build: free for iOS app users, no plan or feature checks
    if (isTrustedIOSAppRequest(req)) {
      return next();
    }

    const method = (req.method || "GET").toUpperCase();
    if (BROWSE_METHODS.has(method)) {
      return next();
    }

    const activeRows = await accessRowsFor(partner, req);
    if (!activeRows.length) {
      return res.status(402).json({
        success: false,
        code: "SUBSCRIPTION_REQUIRED",
        message: "Active subscription required. Please subscribe to continue.",
      });
    }

    // Plan features (managed in admin Subscription Pricing) unlock panel areas
    const feature = requiredFeatureForApi(path, partner.role);
    if (feature && !(await activePlansIncludeFeature(activeRows, feature))) {
      return res.status(403).json({
        success: false,
        code: "FEATURE_LOCKED",
        feature,
        message: `Your plan doesn't include "${feature}". Upgrade your plan to use this.`,
      });
    }

    return next();
  } catch (err) {
    console.error("requireActivePartnerSubscription:", err);
    return res.status(500).json({ message: "Subscription check failed" });
  }
}
