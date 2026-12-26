import { randomUUID } from "node:crypto";
import { price, summary, services, listingReply } from "./whatsappListing.js";
import { buildPropertyUrl } from "./tools/properties.js";
import db from "#db/promise";

const types = ["Apartment", "House", "Plot", "Shop", "Office", "Warehouse"];
const optional = new Set(["features", "photos"]);
const fields = [
  [
    "deal",
    "Would you like to sell or rent out the property?",
    ["Sell", "Rent"],
  ],
  ["type", "Choose your property type.", types],
  ["city", "Which city is it in?"],
  ["address", "Enter the locality and property address."],
  ["pincode", "Enter the property’s 6-digit PIN code, for example 411052."],
  ["price", "Enter the sale price or monthly rent in rupees."],
  [
    "features",
    "Share the main features, for example 2 BHK, 950 sq ft, parking.",
  ],
  ["photos", "Attach 1–5 property photos using the camera or gallery."],
  ["email", "Enter your partner email. New partners should use their Google account email for signup."],
];
function clean(key, value) {
  if (key === "address") {
    if (typeof value !== "string") return null;
    const address = value.trim().replace(/[\r\n]+/g, " ");
    return address && Array.from(address).length <= 120 ? address : null;
  }
  if (key === "pincode") {
    const pin = typeof value === "string" ? value.trim() : Number.isInteger(value) ? String(value) : "";
    return /^[1-9][0-9]{5}$/.test(pin) ? pin : null;
  }
  if (key === "photos") {
    if (!Array.isArray(value) || !value.length || value.length > 5) return null;
    const ids = value.map((v) => String(v?.id ?? v?.media_id ?? v));
    return ids.every((id) => /^\d{1,24}$/.test(id)) ? [...new Set(ids)] : null;
  }
  if (key === "features" && typeof value === "string")
    value = value.replace(/[\r\n]+/g, ", ");
  if (typeof value !== "string" || /[\n\r<>]/.test(value)) return null;
  const v = value.trim();
  const choices = fields.find((f) => f[0] === key)?.[2];
  if (choices) return choices.find((c) => c.toLowerCase() === v.toLowerCase());
  if (key === "price") return price(v);
  if (key === "email")
    return v.length <= 100 && /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i.test(v)
      ? v.toLowerCase()
      : null;
  return v.length <= ({ city: 30, features: 160 }[key] || 0) &&
    /\p{L}/u.test(v)
    ? v
    : null;
}
function step(answers, warning = "") {
  const field = fields.find(([k]) => !Object.hasOwn(answers, k));
  const pending = { kind: "listing", answers, step: field?.[0] || "review" };
  if (!field)
    return {
      pending,
      text:
        "*Check your listing*\n" +
        summary(answers) +
        "\n\nSave a private draft for this WhatsApp number? We’ll email a partner access link. New partners must register with Google and verify this number by OTP before we create the property draft.",
      choices: ["Save draft", "Edit details", "Cancel"],
    };
  let prompt = field[1];
  if (field[0] === "deal") prompt += "\nType Back or Cancel at any point.";
  if (field[0] === "price")
    prompt =
      answers.deal === "Rent"
        ? "What is the monthly rent? For example, ₹25,000."
        : "What is the total sale price? For example, ₹50 lakh.";
  if (
    field[0] === "features" &&
    ["Office", "Shop", "Warehouse", "Plot"].includes(answers.type)
  )
    prompt =
      "What are the main features? For example, 950 sq ft, road access and parking.";
  return {
    pending,
    text: warning + prompt,
    choices: optional.has(field[0]) ? ["Skip"] : field[2],
    button: "Property type",
  };
}
function launch(phone) {
  const {
    WHATSAPP_LISTING_FLOW_ID: published,
    WHATSAPP_LISTING_DRAFT_ID: draft,
    WHATSAPP_FLOW_TEST_PHONE: tester,
  } = process.env;
  if (!published && phone && tester === phone && draft)
    return startListing(draft, "draft");
  return startListing(published);
}
export function startListing(
  flowId = process.env.WHATSAPP_LISTING_FLOW_ID,
  mode = "published"
) {
  if (!/^\d+$/.test(flowId || "")) return step({ compact: true });
  const token = randomUUID();
  const text =
    "Add your address, PIN code and price. Features and photos are optional. Review in chat before saving. Type Chat to answer here instead.";
  return {
    text,
    pending: {
      kind: "listing",
      step: "form",
      token,
      answers: { compact: true },
    },
    interactive: {
      type: "flow",
      body: { text },
      action: {
        name: "flow",
        parameters: {
          mode,
          flow_message_version: "3",
          flow_token: token,
          flow_id: flowId,
          flow_cta: "List your property",
          flow_action: "navigate",
          flow_action_payload: { screen: "LIST_PROPERTY" },
        },
      },
    },
  };
}
export function serviceReply({
  body,
  phone,
  draft,
  form,
  photos = [],
  first = false,
}) {
  const v = body.replace(/^\[(reply|button)\]\s*/, "").trim();
  const key = v.toLowerCase();
  if (
    [
      "talk to our team",
      "talk to team",
      "human",
      "agent",
      "manual",
      "talk to a human",
      "talk to human",
      "call me",
      "प्रतिनिधी",
    ].includes(key)
  )
    return { team: true, handoff: true };
  if (/^(hi+|hello|hey|नमस्ते|नमस्कार|हाय)[ !.👋]*$/iu.test(v) && draft)
    return listingReply("menu");
  if (["menu", "start over", "restart"].includes(key))
    return listingReply("menu");
  if (form) {
    if (
      !draft?.token ||
      draft.step !== "form" ||
      form.flow_token !== draft.token
    )
      return {
        text: "That form expired. Type Menu to start again.",
        pending: draft,
      };
    const answers = { compact: true };
    for (const [field] of fields) {
      const raw = form[field];
      if (
        optional.has(field) &&
        (raw == null ||
          raw === "" ||
          (field === "photos" && Array.isArray(raw) && raw.length === 0) ||
          (field === "features" && typeof raw === "string" && !raw.trim()))
      ) {
        answers[field] = field === "photos" ? [] : "";
        continue;
      }
      const answer = clean(field, raw);
      if (answer) answers[field] = answer;
    }
    return step(answers, "Please complete the missing field. ");
  }
  if (draft?.answers?.compact) {
    if (key === "cancel")
      return {
        ...listingReply("menu"),
        text: "Cancelled. No draft was saved. How else can we help?",
      };
    if (draft.step === "form")
      return key === "chat" || key === "back"
        ? step({ compact: true })
        : launch(phone);
    const a = { ...draft.answers };
    if (
      draft.step === "edit" ||
      (draft.step === "review" && key === "edit details")
    ) {
      const labels = [
        "Sell or rent",
        "Property type",
        "City",
        "Address",
        "PIN code",
        "Price",
        "Features",
        "Photos",
        "Email",
      ];
      const index = labels.findIndex((label) => label.toLowerCase() === key);
      if (draft.step === "edit" && index >= 0) {
        delete a[fields[index][0]];
        return step(a);
      }
      if (key === "back") return step(a);
      return {
        text: "Which detail would you like to change?",
        choices: labels,
        button: "Edit listing",
        pending: { ...draft, step: "edit" },
      };
    }
    if (key === "back") {
      const prev = fields
        .slice(
          0,
          draft.step === "review"
            ? fields.length
            : fields.findIndex(([k]) => k === draft.step)
        )
        .filter(([k]) => Object.hasOwn(a, k))
        .at(-1);
      if (!prev) return listingReply("menu");
      delete a[prev[0]];
      return step(a);
    }
    if (draft.step === "review")
      return ["save draft", "confirm"].includes(key) ? { submit: a } : step(a);
    if (key === "skip" && draft.step === "features")
      return step({ ...a, features: "" });
    if (draft.step === "photos") {
      const ids = clean(
        "photos",
        [...new Set([...(draft.received || []), ...photos])].slice(0, 5)
      );
      if (key === "skip") return step({ ...a, photos: ids || [] });
      if (ids && (key === "done" || ids.length === 5))
        return step(
          { ...a, photos: ids },
          ids.length === 5 ? "All 5 photos received. " : ""
        );
      const result = step(a);
      if (ids) {
        result.text =
          ids.length +
          " of 5 photos received. Send more or tap Done to continue.";
        result.choices = ["Done", "Skip"];
      } else if (key === "done")
        result.text =
          "I haven’t received a photo yet. Attach a JPG or PNG, or tap Skip.";
      result.pending.received = ids || [];
      return result;
    }
    if (key === "skip") return step(a, "This detail is required. ");
    if (draft.step === "email" && key === "done") return step(a);
    if (body.startsWith("[") && !body.startsWith("[reply]"))
      return step(a, "Please use text. ");
    const answer = clean(draft.step, v);
    return answer
      ? step({ ...a, [draft.step]: answer })
      : step(a, "Please check your answer. ");
  }
  if (draft) return listingReply(body, draft);
  if (
    /^(list (your|my) property|post property|list property|sell my property|rent my property)$/i.test(
      v
    ) ||
    /\b(post|list|advertise)\b.*\b(property|flat|house|ad|plot)\b/i.test(v)
  )
    return launch(phone);
  if (["find property", "find a property"].includes(key))
    return {
      text: "Share a WhatsApp location pin for nearby listings, or type your preferred city, budget and requirements. For example, 2 BHK in Pune under ₹70 lakh.",
    };
  if (
    first &&
    /^(hi+|hello|hey|start|help|नमस्ते|नमस्कार|हाय)[ !.👋]*$/iu.test(v)
  )
    return {
      text: "Welcome to *Reparv* 👋\nHow can we help you today?",
      choices: services,
    };
  return listingReply(body);
}

export async function nearby({ latitude, longitude }, conn = db) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    return { text: "Please share a valid location pin or type your city." };
  const [matches] = await conn.query(
    "SELECT propertyName,city,location,listingType,totalSalesPrice,seoSlug, ST_Distance_Sphere(POINT(longitude,latitude),POINT(?,?))/1000 distance FROM properties WHERE status='Active' AND approve='Approved' AND latitude BETWEEN -90 AND 90 AND longitude > -180 AND longitude <= 180 AND (latitude<>0 OR longitude<>0) HAVING distance<=25 ORDER BY distance LIMIT 3",
    [longitude === -180 ? 180 : longitude, latitude]
  );
  if (!matches.length)
    return {
      text: "I couldn’t find a verified listing within 25 km. Which city or area should I try next?",
    };
  return {
    text:
      "Near your location\n\n" +
      matches
        .map((m) =>
          [
            m.propertyName + " · " + Number(m.distance).toFixed(1) + " km",
            [m.location, m.city].filter(Boolean).join(", "),
            [
              m.listingType,
              Number(m.totalSalesPrice) > 0
                ? "₹" + Number(m.totalSalesPrice).toLocaleString("en-IN")
                : "Price on request",
            ]
              .filter(Boolean)
              .join(" · "),
            buildPropertyUrl(m.seoSlug),
          ]
            .filter(Boolean)
            .join("\n")
        )
        .join("\n\n") +
      "\n\nWhich one interests you? You can also tell me your budget.",
  };
}
