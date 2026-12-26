// Upload a draft to the sender's verified WABA. Publishing requires an explicit ID.
import "dotenv/config";
import fs from "node:fs";
const token = process.env.WHATSAPP_ACCESS_TOKEN;
const number = process.env.WHATSAPP_PHONE_NUMBER_ID;
const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
const flow = process.argv[2];
const publish = process.argv[3] === "--publish";
const base =
  "https://graph.facebook.com/" +
  (process.env.WHATSAPP_API_VERSION || "v21.0") +
  "/";
const json = fs.readFileSync(
  new URL("../flows/reparv-listing.json", import.meta.url),
  "utf8"
);
async function request(path, body) {
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  if (!response.ok || result.error)
    throw Error(
      "Meta " +
        result.error?.code +
        " " +
        (result.error?.error_user_msg ||
          result.error?.type ||
          "Request rejected")
    );
  if (result.validation_errors?.length)
    throw Error(JSON.stringify(result.validation_errors));
  return result;
}
async function main() {
  if (!token || !/^\d+$/.test(waba || "") || !/^\d+$/.test(number || ""))
    throw Error("Set WHATSAPP_BUSINESS_ACCOUNT_ID and the sender credentials.");
  if (flow && !/^\d+$/.test(flow)) throw Error("Expected a numeric draft ID.");
  const account = await request(waba + "/phone_numbers?fields=id&limit=100");
  if (!account.data.some((p) => p.id === number))
    throw Error("This is not the configured sender's account.");
  const name = "Reparv Property Listing";
  const flows = (await request(waba + "/flows?fields=id,name,status&limit=100"))
    .data;
  let draft = flows.find(
    (f) => f.name === name && f.status === "DRAFT" && (!flow || f.id === flow)
  );
  if (!draft && flow) throw Error("Draft ID or account mismatch");
  if (draft && !flow) {
    console.log("Existing draft", draft.id);
    throw Error("Specify its ID explicitly to update the existing draft.");
  }
  if (!draft) {
    draft = await request(
      waba + "/flows",
      new URLSearchParams({
        name,
        categories: JSON.stringify(["LEAD_GENERATION"]),
      })
    );
  }
  console.log("Reparv listing draft", draft.id);
  const form = new FormData();
  form.set("name", "flow.json");
  form.set("asset_type", "FLOW_JSON");
  form.set("file", new Blob([json], { type: "application/json" }), "flow.json");
  const upload = await request(draft.id + "/assets", form);
  if (!upload.success) throw Error("Flow upload was not accepted");
  const check = await request(draft.id + "?fields=status,validation_errors");
  if (check.status !== "DRAFT")
    throw Error("Unexpected Flow status " + check.status);
  console.log("Validated", check.status);
  if (publish && check.status === "DRAFT") {
    const result = await request(draft.id + "/publish", new URLSearchParams());
    if (!result.success) throw Error("Publication failed");
    console.log("Published WHATSAPP_LISTING_FLOW_ID=" + draft.id);
  }
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
