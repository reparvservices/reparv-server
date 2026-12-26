# Partner release environment changes

These are settings to merge into the existing production configuration. Keep the existing RDS, storage, session, payment and mail credentials. This checklist describes the intended setup and does not claim that the hosted environment already contains these values.

## Server

The following public identifiers match the configured Reparv sender, listing Flow and Google web client. Set them only on their respective services.

```dotenv
NODE_ENV=production
WEB_GOOGLE_LOGIN_CLIENT_ID=509544297119-mo6659eokfofihibd8tmg087cuptvir1.apps.googleusercontent.com
WHATSAPP_PHONE_NUMBER_ID=1099189176618597
WHATSAPP_LISTING_FLOW_ID=1170587865961709
WHATSAPP_PARTNER_URL=https://partners.reparv.in
WHATSAPP_AUTH_TEMPLATE=auth_template
WHATSAPP_AUTH_TEMPLATE_LANG=en
PARTNER_WHATSAPP_TEMPLATE=partner_app_link
PARTNER_WHATSAPP_TEMPLATE_LANG=en
OTP_VIA_WHATSAPP=1
AI_AGENT_ENABLED=1
OPENAI_MODEL=gpt-4.1-mini
```

- For Flow administration only, use `WHATSAPP_BUSINESS_ACCOUNT_ID=4239903222967122`. Retain the current supported Graph API version in `WHATSAPP_API_VERSION`.
- Keep `WHATSAPP_ACCESS_TOKEN` in the server secret store. Use `WHATSAPP_APP_SECRET` for webhook signatures and `WHATSAPP_WEBHOOK_VERIFY_TOKEN` for the Meta verification challenge. The code also accepts `META_APP_SECRET` or `APP_SECRET` for signatures and `WHATSAPP_VERIFY_TOKEN` or `VERIFY_TOKEN` for verification. Use the actual Meta app secret, separate from the session secret.
- Verify `JWT_SECRET`, `SESSION_SECRET`, `OPENAI_API_KEY`, `TWO_FACTOR_API_KEY`, `EMAIL_HOST`, `EMAIL_USER`, `EMAIL_PASS` and existing S3 settings. Never expose these in Vite variables or mobile builds.
- Production writes and messaging require `READ_ONLY_DB=false` and `DISABLE_OUTBOUND=false`. Preserve the existing cron schedule and payment configuration. Omit local test settings including `LOCAL_PARTNER_TRIALS`, `WHATSAPP_FLOW_TEST_PHONE`, `CAPTURE_WHATSAPP_DRAFT` and local outbound overrides.
- Configure the Google web client for authorized JavaScript origin `https://partners.reparv.in`. The API serves the client ID to the partner page. No Google client secret is needed for this ID-token flow.
- Verify Meta's callback is `https://aws-api.reparv.in/webhooks/whatsapp-chat` with the messages subscription. Check the approved English templates including `reparv_welcome`. The admin inbox controls Manual and Automatic modes separately. Enabling AI does not switch the global mode.
- The trial comes from the active zero-price project trial in `subscription_plans`. No duration variable is needed.

## Web build settings

| Build | Variable | Value |
| --- | --- | --- |
| Partner | VITE_BACKEND_URL | https://aws-api.reparv.in |
| Admin | VITE_API_BASE_URL | https://aws-api.reparv.in |
| Both | VITE_S3_IMAGE_URL | https://reparv-assets.s3.ap-south-1.amazonaws.com |

Keep the existing Razorpay public key and Maps configuration. Leave `VITE_APP_PLATFORM` unset for the normal partner website. Vite settings take effect at build time.

## Native partner app

Match `IOS_APP_CLIENT_KEY` in the API and iOS app build environment. This identifier ships with the app and is not proof of device authenticity. Do not use a server secret for it. Android uses the normal subscription flow.

## Database compatibility

Google login requires the Google link table. The application serializes project partner registration and identity changes on the same MySQL writer, including when the optional reservation triggers are unavailable. Writes from old deployments or direct SQL do not participate in this lock. See [database checks and migration prerequisites](partner-database-rollout.md). Do not run the trigger migration until RDS supports it.
