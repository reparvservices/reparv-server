// The same choice titles are echoed by the Cloud API as button/list replies.
export const services = [
  "List your property",
  "Find property",
  "Talk to our team",
];
const listingTypes = [
  "Rent my property",
  "Sell my property",
  "Post commercial",
];
const options = ["Book a site visit", "Partner help", "Talk to team"];
const range = (start, n, suffix) =>
  Array.from({ length: n }, (_, i) => start + i + " " + suffix);
const choice = (key, label, prompt, choices, button) => ({
  key,
  label,
  prompt,
  choices,
  button,
});
const field = (key, label, prompt, validate) => ({
  key,
  label,
  prompt,
  validate,
});
const words = (v) =>
  !/^skip$/i.test(v) &&
  v.length <= 70 &&
  /\p{L}/u.test(v) &&
  !/https?:|[\n\r<>]/i.test(v);
const homeTypes = [
  "Apartment",
  "Builder floor",
  "House / Villa",
  "Plot",
  "Farmhouse",
  "Studio",
];
const commercialTypes = [
  "Office",
  "Shop",
  "Showroom",
  "Warehouse",
  "Commercial plot",
];
const cities = [
  "Nagpur",
  "Pune",
  "Mumbai",
  "Nashik",
  "Thane",
  "Amravati",
  "Wardha",
  "Other city",
];
const age = [
  "Under 1 year",
  "1–5 years",
  "6–10 years",
  "11–20 years",
  "Over 20 years",
];
export function price(value) {
  const m = value
    .toLowerCase()
    .replace(/[,₹\s]/g, "")
    .match(/^(\d+(?:\.\d{1,2})?)(k|l|lac|lakh|lakhs|cr|crore)?$/);
  if (!m) return null;
  const amount = Math.round(
    Number(m[1]) *
      ({
        k: 1000,
        l: 1e5,
        lac: 1e5,
        lakh: 1e5,
        lakhs: 1e5,
        cr: 1e7,
        crore: 1e7,
      }[m[2]] || 1)
  );
  return amount >= 1 && amount <= 1e12 ? amount.toLocaleString("en-IN") : null;
}
export function steps(a) {
  const commercial = a.purpose === "Post commercial";
  const rent = a.purpose === "Rent my property" || a.deal === "Rent out";
  const plot = /plot/i.test(a.type || "");
  const residential = !commercial && !plot;
  return [
    choice("purpose", "Listing", "What would you like to post?", listingTypes),
    commercial &&
      choice("deal", "Offer", "Is your commercial property for rent or sale?", [
        "Rent out",
        "Sell",
      ]),
    choice("role", "Posted by", "Are you the owner, a broker or a builder?", [
      "Owner",
      "Broker",
      "Builder",
    ]),
    choice(
      "city",
      "City",
      "Where is the property? Choose a city or type its name.",
      cities,
      "Select city"
    ),
    a.city === "Other city" &&
      field("customCity", "City", "Please type your city name.", words),
    choice(
      "type",
      "Property type",
      "What kind of property is it?",
      commercial ? commercialTypes : homeTypes,
      "Property type"
    ),
    field(
      "price",
      rent ? "Monthly rent (₹)" : "Sale price (₹)",
      rent
        ? "What monthly rent do you expect in rupees? For example, 25000."
        : "What is your asking price in rupees? For example, 65 lakh.",
      price
    ),
    residential &&
      a.type !== "Studio" &&
      choice(
        "bhk",
        "Configuration",
        "How many bedrooms?",
        ["1 RK", ...range(1, 9, "BHK")],
        "Select BHK"
      ),
    !plot &&
      choice(
        "bath",
        "Bathrooms",
        "How many bathrooms?",
        range(commercial ? 0 : 1, 10, "bath"),
        "Select bathrooms"
      ),
    residential &&
      choice(
        "balcony",
        "Balconies",
        "How many balconies?",
        range(0, 10, "balcony"),
        "Select balconies"
      ),
    !plot &&
      field(
        "floor",
        "Floor",
        "Which floor? Enter Ground, Basement or a floor number.",
        (v) => /^(ground|basement|g|\d{1,3}(st|nd|rd|th)?)( floor)?$/i.test(v)
      ),
    !plot &&
      field(
        "floors",
        "Total floors",
        "How many floors does the building have? Include at least the floor you entered.",
        (v) =>
          /^[1-9]\d{0,2}$/.test(v) && Number(v) >= (parseInt(a.floor, 10) || 0)
      ),
    rent &&
      residential &&
      choice("tenants", "Available for", "Who can rent the property?", [
        "Anyone",
        "Families",
        "Individuals",
      ]),
    choice("available", "Availability", "When is it available?", [
      "Immediately",
      "Next week",
      "Next month",
    ]),
    !plot &&
      choice("furnishing", "Furnishing", "How is it furnished?", [
        "Fully furnished",
        "Semi furnished",
        "Unfurnished",
      ]),
    field(
      "area",
      plot ? "Plot area (sq ft)" : "Built-up area (sq ft)",
      plot
        ? "Enter the plot area in square feet."
        : "Enter the built-up area in square feet.",
      (v) => /^[1-9]\d{0,8}(\.\d{1,2})?$/.test(v)
    ),
    !plot &&
      choice(
        "age",
        "Property age",
        "How old is this property?",
        age,
        "Select age"
      ),
    field(
      "locality",
      "Locality",
      "Which locality in " + (a.customCity || a.city) + "?",
      words
    ),
    field(
      "building",
      "Building / project",
      "Enter the building or project name, or type Skip.",
      (v) => /^skip$/i.test(v) || words(v)
    ),
    field(
      "name",
      "Contact",
      "What name should the Reparv team use to contact you?",
      words
    ),
    field(
      "email",
      "Email",
      "Enter your email address or type Skip. We’ll use your WhatsApp number for follow-up.",
      (v) =>
        /^skip$/i.test(v) ||
        (v.length <= 100 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))
    ),
  ].filter(Boolean);
}
export function summary(a) {
  if (a.compact)
    return [
      a.deal + " · " + a.type,
      a.address.toLowerCase().endsWith(" " + a.city.toLowerCase()) ||
      a.address.toLowerCase().endsWith("," + a.city.toLowerCase())
        ? a.address
        : a.address + ", " + a.city,
      a.pincode && "PIN code " + a.pincode,
      (a.deal === "Rent" ? "Monthly rent" : "Sale price") + " ₹" + a.price,
      a.features,
      a.photos?.length
        ? a.photos.length === 1
          ? "1 photo"
          : a.photos.length + " photos"
        : "Photos can be added later",
      a.email,
    ]
      .filter(Boolean)
      .join("\n");
  return steps(a)
    .filter(
      (s) => a[s.key] && a[s.key] !== "Other city" && !/^skip$/i.test(a[s.key])
    )
    .map((s) => s.label + ": " + a[s.key])
    .join("\n");
}
function ask(answers, error = "") {
  const next = steps(answers).find((s) => !answers[s.key]);
  const pending = { kind: "listing", answers, step: next?.key || "review" };
  if (!next)
    return {
      pending,
      text:
        "*Review your property*\n" +
        summary(answers) +
        "\n\nSubmit for team review? This won’t publish the property immediately.",
      choices: ["Submit listing", "Back", "Cancel"],
    };
  return {
    pending,
    text:
      error +
      next.prompt +
      "\n\nType Back to change the last answer or Cancel to stop.",
    choices: next.choices,
    button: next.button,
  };
}
function menu() {
  return {
    text: "Welcome to *Reparv* 👋\nHow can we help you today? You can also type a property question.",
    choices: services,
  };
}
export function listingReply(body, draft) {
  const tapped = body.startsWith("[reply] ");
  const v = body.replace(/^\[(reply|button)\]\s*/, "").trim();
  const key = v.toLowerCase();
  if (/^(menu|start over|restart)$/.test(key)) return menu();
  if (key === "talk to team" || key === "talk to our team")
    return {
      handoff: true,
      text: "I’ll leave this chat with the Reparv team.",
    };
  if (draft) {
    const a = { ...draft.answers };
    if (/^cancel$/i.test(v))
      return {
        ...menu(),
        text: "Listing cancelled. Nothing was submitted.\nHow else can we help?",
      };
    if (key === "back") {
      const last = steps(a)
        .filter((s) => a[s.key])
        .at(-1);
      if (!last) return menu();
      delete a[last.key];
      return ask(a);
    }
    if (draft.step === "review") {
      if (["submit listing", "confirm"].includes(key))
        return { submit: a, handoff: true };
      return ask(a);
    }
    const next = steps(a).find((s) => !a[s.key]);
    if (!next || next.key !== draft.step) return ask(a);
    let answer = next.choices?.find((c) => c.toLowerCase() === key);
    if (!tapped && !answer) {
      if (next.key === "city" && words(v)) answer = v;
      else if (next.validate?.(v)) answer = next.key === "price" ? price(v) : v;
      else if (/^\d$/.test(v) && ["bhk", "bath", "balcony"].includes(next.key))
        answer = next.choices.find((c) => c.startsWith(v + " "));
    }
    if (
      !answer ||
      /^\[(image|audio|video|document|location|sticker)\]/i.test(v)
    )
      return ask(a, "Please check your answer. ");
    a[next.key] = answer;
    return ask(a);
  }
  if (
    /^(hi+|hello|hey|start|services|help|namaste|नमस्कार|नमस्ते|हाय|menu)[ !.👋]*$/iu.test(
      v
    )
  )
    return menu();
  if (
    (/\b(sell|rent out) my (property|flat|house|plot)\b/i.test(v) &&
      key !== "sell my property") ||
    key === "list my property" ||
    /\b(post|list|advertise)\b.*\b(property|flat|house|ad|plot)\b/i.test(v)
  )
    return ask({});
  const purpose = listingTypes.find((t) => t.toLowerCase() === key);
  if (purpose) return ask({ purpose });
  if (key === "other services")
    return { text: "Choose a Reparv service.", choices: options };
  if (key === "find a property" || key === "find property")
    return {
      text: "Which city, budget and property type do you have in mind? Tell me whether you want to buy or rent.",
    };
  if (key === "book a site visit")
    return {
      text: "Which property would you like to visit? Share its name and city.",
    };
  if (key === "partner help")
    return {
      text: "How can we help with your partner account, leads or subscription?",
      choices: ["Talk to team", "Menu"],
    };
  if (
    tapped &&
    [
      "Submit listing",
      "Back",
      ...steps({ purpose: "Post commercial" }).flatMap((s) => s.choices || []),
      ...homeTypes,
    ].includes(v)
  )
    return {
      ...menu(),
      text: "That listing step is no longer active. Please start a new listing.",
    };
  return null;
}
export function interactive(text, choices, button = "Select option") {
  if (!choices?.length || choices.length > 10 || text.length > 1024)
    throw Error("Invalid WhatsApp menu");
  const rows = choices.map((title, i) => ({
    id: "reparv_" + i + "_" + title.toLowerCase().replace(/[^a-z0-9]/g, "_"),
    title,
  }));
  const buttons = rows.length <= 3;
  if (
    rows.some((r) => r.title.length > (buttons ? 20 : 24)) ||
    button.length > 20
  )
    throw Error("Invalid option length");
  return {
    type: buttons ? "button" : "list",
    body: { text },
    action: buttons
      ? { buttons: rows.map((reply) => ({ type: "reply", reply })) }
      : { button, sections: [{ rows }] },
  };
}
