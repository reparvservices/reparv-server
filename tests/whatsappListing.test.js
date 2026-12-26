import test from "node:test";
import assert from "node:assert/strict";
import {
  interactive,
  listingReply,
  summary,
} from "../src/ai/whatsappListing.js";

function walk(values) {
  let reply;
  for (const value of values) {
    reply = listingReply(value, reply?.pending);
    assert.ok(reply, value);
    if (reply.choices) interactive(reply.text, reply.choices, reply.button);
  }
  return reply;
}
test("rental listing contains every selected attribute and waits for confirmation", () => {
  const reply = walk([
    "Hi",
    "[reply] List my property",
    "[reply] Rent my property",
    "Broker",
    "Other city",
    "Nanded",
    "Apartment",
    "90k",
    "4 BHK",
    "2",
    "3",
    "2nd floor",
    "4",
    "Anyone",
    "Immediately",
    "Semi furnished",
    "3000",
    "1–5 years",
    "Central",
    "Sample Tower",
    "Example",
    "Skip",
  ]);
  assert.equal(reply.pending.step, "review");
  assert.equal(reply.submit, undefined);
  assert.match(reply.text, /90,000/);
  assert.match(reply.text, /Nanded/);
  assert.equal(listingReply("Back", reply.pending).pending.step, "email");
  assert.equal(listingReply("Cancel", reply.pending).pending, undefined);
  const saved = listingReply("[reply] Submit listing", reply.pending);
  assert.equal(saved.submit.bhk, "4 BHK");
  assert.equal(saved.handoff, true);
  assert.match(summary(saved.submit), /2 bath/);
});
test("commercial plot skips residential and building questions", () => {
  const reply = walk([
    "Post commercial",
    "Sell",
    "Builder",
    "Nagpur",
    "Commercial plot",
    "1.5 cr",
    "Next month",
    "3000",
    "North",
    "Skip",
    "Example",
    "Skip",
    "CONFIRM",
  ]);
  assert.equal(reply.submit.price, "1,50,00,000");
  assert.equal(reply.submit.floor, undefined);
  assert.equal(reply.submit.bhk, undefined);
});
test("invalid answers and out of date confirmations cannot submit a property", () => {
  const reply = walk([
    "Sell my property",
    "Owner",
    "Pune",
    "Apartment",
    "zero",
  ]);
  assert.equal(reply.pending.step, "price");
  assert.equal(listingReply("CONFIRM", reply.pending).submit, undefined);
  assert.equal(listingReply("[reply] Submit listing").submit, undefined);
  assert.equal(listingReply("Menu", reply.pending).pending, undefined);
});
test("services and AI chat remain accessible", () => {
  assert.ok(
    listingReply("[reply] Other services").choices.includes("Book a site visit")
  );
  assert.equal(listingReply("[reply] Talk to team").handoff, true);
  assert.equal(listingReply("Find a flat in Pune"), null);
});
