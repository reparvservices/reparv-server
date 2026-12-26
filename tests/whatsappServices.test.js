import test from "node:test";
import assert from "node:assert/strict";
import {
  serviceReply,
  startListing,
  nearby,
} from "../src/ai/whatsappServices.js";
import { accessLink } from "../src/ai/whatsappDrafts.js";
import { extractIncomingMessages } from "../src/portals/webhooks/controllers/whatsappChatWebhookController.js";
import { readFileSync } from "node:fs";
test("Reparv greeting has three services and a direct callback", () => {
  const choices = serviceReply({ body: "Hi" }).choices;
  assert.deepEqual(choices, [
    "List your property",
    "Find property",
    "Talk to our team",
  ]);
  assert.equal(serviceReply({ body: "[reply] Talk to our team" }).team, true);
  assert.match(
    serviceReply({ body: "[reply] Find property" }).text,
    /location/
  );
  assert.equal(serviceReply({ body: "I need a 2 BHK in Pune" }), null);
});
test("compact fallback supports photo batches and explicit review", () => {
  let msg = startListing("");
  for (const body of [
    "Sell",
    "Apartment",
    "Pune",
    "Baner Rd",
    "411045",
    "55 lakh",
    "2 BHK",
  ]) {
    msg = serviceReply({ body, draft: msg.pending });
  }
  assert.equal(msg.pending.step, "photos");
  msg = serviceReply({ body: "Done", draft: msg.pending });
  assert.equal(msg.pending.step, "photos");
  msg = serviceReply({
    body: "[image]",
    draft: msg.pending,
    photos: ["123", "456"],
  });
  msg = serviceReply({ body: "Done", draft: msg.pending });
  assert.deepEqual(msg.pending.answers.photos, ["123", "456"]);
  msg = serviceReply({ body: "test@example.org", draft: msg.pending });
  assert.equal(msg.pending.step, "review");
  assert.equal(msg.submit, undefined);
  const confirm = serviceReply({
    body: "[reply] Save draft",
    draft: msg.pending,
  });
  assert.equal(confirm.submit.price, "55,00,000");
  assert.equal(accessLink(false).endsWith("/login?mode=signup"), true);
  assert.equal(accessLink(true).endsWith("/login"), true);
});
test("native flow matches the entry screen and does not accept another sender's token", () => {
  const def = JSON.parse(
    readFileSync(
      new URL("../src/ai/flows/reparv-listing.json", import.meta.url)
    )
  );
  const launch = startListing("123");
  assert.equal(
    launch.interactive.action.parameters.flow_action_payload.screen,
    def.screens[0].id
  );
  const fields = def.screens[0].layout.children[0].children;
  assert.ok(fields.some((f) => f.type === "PhotoPicker"));
  assert.equal(fields.at(-1)["on-click-action"].name, "complete");
  assert.match(
    serviceReply({
      body: "[form]",
      draft: launch.pending,
      form: { flow_token: "wrong" },
    }).text,
    /expired/
  );
});
test("location pins stay structured and select only nearby approved properties", async () => {
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
  const [msg] = extractIncomingMessages({
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: "123" },
              messages: [
                {
                  id: "abc",
                  from: "919999999999",
                  type: "location",
                  location: { latitude: 21, longitude: 79, name: "Nagpur" },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const r = await nearby(msg.flowPayload.pin, {
    query: async (sql, args) => {
      assert.match(sql, /approve='Approved'/);
      assert.match(sql, /distance<=25/);
      assert.deepEqual(args, [79, 21]);
      return [
        [
          {
            propertyName: "Example",
            distance: 1.54,
            totalSalesPrice: 5000000,
            seoSlug: "example",
          },
        ],
      ];
    },
  });
  assert.match(r.text, /Example · 1.5 km/);
  assert.match(r.text, /50,00,000/);
});

test("unpublished listing form is limited to the configured test phone", (t) => {
  const saved = { ...process.env };
  t.after(() => {
    for (const k of [
      "WHATSAPP_LISTING_FLOW_ID",
      "WHATSAPP_LISTING_DRAFT_ID",
      "WHATSAPP_FLOW_TEST_PHONE",
    ]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  delete process.env.WHATSAPP_LISTING_FLOW_ID;
  process.env.WHATSAPP_LISTING_DRAFT_ID = "1234";
  process.env.WHATSAPP_FLOW_TEST_PHONE = "919999999999";
  const launch = (phone) =>
    serviceReply({ phone, body: "[reply] List your property" });
  assert.equal(launch("918888888888").interactive, undefined);
  const r = launch("919999999999");
  assert.equal(r.interactive.action.parameters.mode, "draft");
  assert.equal(r.interactive.action.parameters.flow_id, "1234");
  assert.equal(r.interactive.action.parameters.flow_token, r.pending.token);
  assert.equal(
    serviceReply({ body: "Chat", draft: r.pending }).pending.step,
    "deal"
  );
  process.env.WHATSAPP_LISTING_FLOW_ID = "7777";
  assert.equal(
    launch("919999999999").interactive.action.parameters.mode,
    "published"
  );
});

test("office sale, five images and price correction keep one review", () => {
  let reply = startListing("");
  const answer = (body, photos) =>
    (reply = serviceReply({ body, photos, draft: reply.pending }));
  for (const value of ["Sell", "Office", "pune", "karve nagar pune", "411052"])
    answer(value);
  assert.match(reply.text, /total sale price/);
  answer("50 k");
  assert.doesNotMatch(reply.text, /BHK/);
  answer("Office with parking");
  assert.ok(!reply.choices?.includes("Done"));
  answer("Done");
  assert.match(reply.text, /haven’t received/);
  answer("[image]", ["1", "2", "2"]);
  assert.match(reply.text, /2 of 5/);
  answer("[image]", ["3", "4", "5"]);
  assert.equal(reply.pending.step, "email");
  assert.ok(!reply.choices?.includes("Done"));
  answer("fixture@example.org");
  assert.match(reply.text, /₹50,000/);
  assert.doesNotMatch(reply.text, /pune, pune/);
  answer("[reply] Edit details");
  answer("[reply] Price");
  answer("50 lakh");
  assert.match(reply.text, /₹50,00,000/);
  assert.equal(reply.pending.step, "review");
  assert.equal(reply.pending.answers.photos.length, 5);
  assert.equal(reply.submit, undefined);
});

test("Skip on features and photos preserves the draft and required fields", () => {
  let msg = startListing("");
  const answer = (body, photos) =>
    (msg = serviceReply({ body, photos, draft: msg.pending }));
  for (const value of ["Sell", "Office", "Skip"]) answer(value);
  assert.equal(msg.pending.step, "city");
  for (const value of ["Pune", "Karve Nagar", "411052", "50 lakh"]) answer(value);
  assert.deepEqual(msg.choices, ["Skip"]);
  answer("[reply] Skip");
  assert.equal(msg.pending.step, "photos");
  assert.deepEqual(msg.choices, ["Skip"]);
  answer("skip");
  assert.equal(msg.pending.step, "email");
  answer("Back");
  assert.equal(msg.pending.step, "photos");
  answer("[reply] Skip");
  answer("fixture@example.org");
  assert.equal(msg.pending.step, "review");
  assert.match(msg.text, /Karve Nagar/);
  assert.doesNotMatch(msg.text, /\bskip\b/i);
  answer("Edit details");
  answer("Photos");
  answer("[image]", ["101"]);
  assert.ok(msg.choices.includes("Skip"));
  answer("[reply] Skip");
  answer("Save draft");
  assert.deepEqual(msg.submit.photos, ["101"]);
  assert.equal(msg.submit.features, "");
  assert.equal(msg.submit.price, "50,00,000");
});

test("native form with omitted optional details goes directly to review", async () => {
  const { uploadPhotos } = await import("../src/ai/whatsappDrafts.js");
  const def = JSON.parse(
    readFileSync(
      new URL("../src/ai/flows/reparv-listing.json", import.meta.url)
    )
  );
  const fields = def.screens[0].layout.children[0].children;
  assert.equal(
    fields.find((f) => f.name === "photos")["min-uploaded-photos"],
    0
  );
  assert.equal(fields.find((f) => f.name === "features").required, false);
  for (const omitted of [
    {},
    { features: "", photos: [] },
    { features: null, photos: null },
  ]) {
    const draft = startListing("123").pending;
    const form = {
      flow_token: draft.token,
      deal: "Rent",
      type: "Office",
      city: "Pune",
      address: "Karve Nagar",
      pincode: "411052",
      price: "50000",
      email: "fixture@example.org",
      ...omitted,
    };
    const result = serviceReply({ body: "[form]", draft, form });
    assert.equal(result.pending.step, "review");
    const { submit } = serviceReply({
      body: "Save draft",
      draft: result.pending,
    });
    assert.deepEqual(submit.photos, []);
    assert.deepEqual(await uploadPhotos(submit.photos), []);
    assert.equal(submit.features, "");
  }
});

test("the WhatsApp address accepts free text without a fixed format", () => {
  const screen = JSON.parse(
    readFileSync(new URL("../src/ai/flows/reparv-listing.json", import.meta.url))
  ).screens[0];
  const fields = screen.layout.children[0].children;
  const address = fields.find((field) => field.name === "address");
  assert.equal(address.required, true);
  assert.equal(address.type, "TextArea");
  assert.equal(address.pattern, undefined);
  assert.equal(fields.at(-1)["on-click-action"].payload.address, "${form.address}");
  const draft = startListing("123").pending;
  const submit = value => serviceReply({
    body: "[form]", draft,
    form: {
      flow_token: draft.token, deal: "Sell", type: "Office", city: "Pune",
      address: value, pincode: "411052", price: "50000", email: "fixture@example.org"
    }
  }).pending;
  for (const value of ["Khamla", "411052", "४११०५२", "12/3-B", "कर्वे नगर, पुणे", "Near A & B", "12 <Road>", "A".repeat(address["max-length"])]) {
    const pending = submit(value);
    assert.equal(pending.step, "review");
    assert.equal(pending.answers.address, value);
  }
  assert.equal(submit("Flat 5\nMG Road").answers.address, "Flat 5 MG Road");
  for (const invalid of ["", "  ", null, "B".repeat(121)]) {
    assert.equal(submit(invalid).step, "address");
  }
});

test("PIN code is required, validated and editable without losing other answers", () => {
  const fields = JSON.parse(
    readFileSync(new URL("../src/ai/flows/reparv-listing.json", import.meta.url))
  ).screens[0].layout.children[0].children;
  const pin = fields.find(f => f.name === "pincode");
  assert.equal(pin.required, true);
  assert.equal(fields.at(-1)["on-click-action"].payload.pincode, "${form.pincode}");
  const pattern = new RegExp(pin.pattern);
  const draft = startListing("123").pending;
  const form = {
    flow_token: draft.token, deal:"Rent", type:"Office", city:"Pune",
    address:"Karve Nagar", price:"50000", email:"fixture@example.org"
  };
  for (const pincode of [undefined, "", "012345", "12345", "1234567", "41A052", ["411052"]]) {
    if (typeof pincode === "string") assert.equal(pattern.test(pincode), false);
    const result = serviceReply({body:"[form]", draft, form:{...form,pincode}});
    assert.equal(result.pending.step,"pincode");
    assert.equal(result.pending.answers.address,form.address);
    assert.equal(serviceReply({body:"Skip",draft:result.pending}).pending.step,"pincode");
  }
  assert.ok(pattern.test("411052"));
  let msg=serviceReply({body:"[form]", draft, form:{...form,pincode:411052}});
  assert.match(msg.text,/PIN code 411052/);
  for (const body of ["Edit details","[reply] PIN code","411001","Save draft"])
    msg=serviceReply({body,draft:msg.pending});
  assert.equal(msg.submit.pincode,"411001");
  assert.equal(msg.submit.address,form.address);
});
