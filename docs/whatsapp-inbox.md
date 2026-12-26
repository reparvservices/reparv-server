# Reparv WhatsApp inbox

The admin route is `/whatsapp-chat` under Leads. The browser uses the signed-in admin session. Only the backend uses Meta credentials.

## Release

1. Apply `migrations/2026-12-19_whatsapp_inbox.sql` on a new database. The existing shared Reparv database already has both tables. Existing messages remain available.
2. Configure the server's secret store with `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET` and `WHATSAPP_WEBHOOK_VERIFY_TOKEN`. For a shared Meta app the backend also recognizes `APP_SECRET` and `VERIFY_TOKEN`. The signing secret and verification token have different purposes. Keep both out of the frontend, source control and logs.
3. Set `OTP_VIA_WHATSAPP=1` and keep `TWO_FACTOR_API_KEY` available for SMS fallback. When local outbound guards are enabled, WhatsApp and SMS require their respective opt-ins. The live sender can reach real users even in local development.
4. Deploy the API before the admin frontend. Configure the admin build's `VITE_API_BASE_URL` for the corresponding API. Confirm its session cookies are accepted.
5. Meta must subscribe the app to the WhatsApp business account and to the messages field at `https://aws-api.reparv.in/webhooks/whatsapp-chat`. Preserve the separate Lead Ads page subscription. An unsigned webhook POST should return 401. A valid signature is checked on the raw body. The backend returns 503 on persistence failure so Meta can retry.

## Verification

Use a consenting test account to message Reparv first. Confirm its conversation appears, open it, reply and check the status. Test a duplicate webhook in isolation and confirm a single stored message. A closed 24-hour reply window requires a template. Only use marketing templates with the appropriate recipient opt-in.

The shared inbox marks inbound messages seen for the team. It polls recent messages every four seconds while visible. Historical rows without status metadata have no delivery label. Messages sent outside this backend are not automatically imported. Attachments are downloaded from Meta on demand and may expire. OTP history contains a masked description only. SMS fallback is triggered on a send error, not on a later delivery failure.

Use `npm test` for offline checks. The optional integration test runs with `WA_TEST_MYSQL=true node -r dotenv/config --test tests/whatsappInbox.test.js` against connection-scoped temporary tables and a mocked sender.

## Reaper automatic replies

Apply `migrations/2026-12-19_whatsapp_agent.sql` after the inbox migration and deploy the API and admin builds. Supply `OPENAI_API_KEY`, `OPENAI_MODEL`, `AI_AGENT_ENABLED=1` and the WhatsApp credentials. The API must have write access. The queue runs from `src/server.js` independently of subscription cron. Do not share a database across different WhatsApp business numbers. All running workers with access to this database can process queued messages.

The inbox starts in Manual. Switch one chat to Automatic for a pilot. The inbox default controls chats without an override. Use inbox default removes a chat override. Changes apply to new signed messages. Take over pauses a chat. A message already sent to Meta cannot be recalled. Recognized active project, sales and territory accounts use partner guidance. Audience overrides affect guidance only.

Reaper sends up to 16 recent text entries from the last 24 hours to the configured OpenAI account with storage disabled for the Responses API. It excludes authentication templates and reads public listing details, guides, FAQs and active plan prices on demand. It uses attachment captions, without downloading files into the model. Review disclosure and consent for AI chat and signup notifications before activation.

For a visit or booking enquiry, the person must reply CONFIRM directly to the summary within 30 minutes. CANCEL clears the pending request. A confirmed request creates a new WhatsApp enquiry using the sender number and adds a follow-up for a visit. Staff confirm availability. No payment or inventory hold occurs. HUMAN requests a person and STOP pauses automated chat. Interrupted or failed jobs require review and manual reactivation.

New partner records trigger the English reparv_welcome template, independently of chat mode. The web join flow also keeps its partner app link. There is no historical backfill. Check whatsapp_partner_welcomes for failed or interrupted sends before manually resending. The unique key is the partner role and registration ID.

## Temporary real WhatsApp test on a development Mac

The admin can run on port 5174 with VITE_API_BASE_URL=http://localhost:3000. Running those two servers alone leaves Meta sending inbound events to the hosted callback.

With the local API running and ngrok configured, run `npm run whatsapp:local` from reparv-server. This changes routing for **every chat on the configured WhatsApp number** for one hour. It exposes only the WhatsApp webhook. The local database and WhatsApp sender may still be live. Keep the Mac awake and connected.

Wait for the phone override confirmation. Switch the test chat to Automatic, send a fresh WhatsApp message from the test handset and check the inbox for the Reaper reply. Earlier messages are not replayed.

Ctrl+C in the tunnel process restores the app callback early. An unexpected shutdown or loss of connectivity can prevent automatic cleanup. If interrupted, reconnect and run `npm run whatsapp:restore` from the same directory. Keep the ignored .whatsapp-tunnel.pid file until restoration succeeds. The recovery command checks the recorded URL before removing the phone override.

## Three-service menu and native property Flow

Apply migrations through `2026-12-22_whatsapp_flow.sql`. The WhatsApp number must use the API running this code. Opening the local admin alone does not change the webhook. In Automatic, send Hi to get List your property, Find property and Talk to our team. Manual overrides still win.

- Set `WHATSAPP_BUSINESS_ACCOUNT_ID` to the WhatsApp account that owns the sender. The local test tunnel prints this numeric ID on the first verified inbound event. Run `npm run whatsapp:flow` to create or update the draft using `src/ai/flows/reparv-listing.json`. Check the draft in WhatsApp Manager. Publication makes the asset immutable. To publish the reviewed version use `npm run whatsapp:flow -- DRAFT_ID --publish`. Set `WHATSAPP_LISTING_FLOW_ID` to the returned published ID and restart the API. For a private test before publishing, set `WHATSAPP_LISTING_DRAFT_ID` and `WHATSAPP_FLOW_TEST_PHONE` (country code and digits only). Only that number gets the native form in draft mode. Everyone else in Automatic uses the chat questions until a published ID is configured. Type Chat at the form prompt to switch to chat questions.
- The signed response must match the conversation token. Save draft uploads up to five pictures to the configured property image storage and saves a private Draft for an active project partner. New Indian mobile numbers get a signup link. The existing partner website must use the updated signup API to link submissions on OTP registration within 30 days. Inactive or ambiguous accounts go to the team.
- Access links default to https://partners.reparv.in/login. Configure `WHATSAPP_PARTNER_URL` for a different HTTPS partner site. Local email guards block mail unless `ALLOW_WHATSAPP_PARTNER_EMAIL=true` enables this specific email. The WhatsApp link works independently. Normal publication validation remains in the partner dashboard.
- A location pin returns up to three approved listings within 25 km. Text queries use Reaper. A team request creates a WhatsApp enquiry, acknowledges the reference number and hands the chat to Manual.

## Offline local inbox

Start the dedicated MySQL instance on 127.0.0.1 port 3307. The server reads the commented local DB settings in the development .env and requires the database name reparv_local. Run `npm run whatsapp:inbox` instead of starting a second API on port 3000. It initializes the local WhatsApp tables and creates an Automatic chat for the fictional number +1 202-555-0147. Existing Manual overrides remain in effect.

From another terminal in reparv-server, run `npm run whatsapp:inbox -- Hi` or `npm run whatsapp:inbox -- "List your property"`. Inspect Local WhatsApp test in the admin inbox. The server logs the button choices. This mode exercises the signed webhook and queue with local text replies. It disables live delivery, templates, free-form AI, native Flows and cron. After a handoff, switch the fictional chat back to Automatic to resume. Do not point a live webhook at this offline server.
