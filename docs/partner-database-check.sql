-- Run on one already-selected schema. Returns metadata and counts only.
START TRANSACTION READ ONLY;
SELECT DATABASE() AS db_name, VERSION() AS db_version, @@port AS db_port,
       @@log_bin AS binary_logging, @@log_bin_trust_function_creators AS trusted_creators;

SELECT table_name FROM information_schema.tables
WHERE table_schema = DATABASE() AND table_name IN
  ('projectpartner_google', 'projectpartner_identity', 'partner_join_leads',
   'whatsapp_admin_chat', 'whatsapp_message_meta', 'whatsapp_agent_threads',
   'whatsapp_agent_jobs', 'whatsapp_partner_welcomes', 'whatsapp_flow_events',
   'whatsapp_listing_requests', 'subscription_plans', 'user_subscriptions')
ORDER BY table_name;

SELECT trigger_name, event_manipulation FROM information_schema.triggers
WHERE trigger_schema = DATABASE() AND event_object_table = 'projectpartner';

WITH account_keys AS (
  SELECT status, loginstatus,
    IF(LENGTH(TRIM(email)) > 0, COUNT(*) OVER (PARTITION BY LOWER(TRIM(email))), 0) AS emails,
    COUNT(*) OVER (PARTITION BY TRIM(contact)) AS phones
  FROM projectpartner
)
SELECT COUNT(*) AS partners,
       COUNT(IF(emails > 1 OR phones > 1, 1, NULL)) AS shared_accounts,
       COUNT(IF((emails > 1 OR phones > 1) AND status = 'Active' AND loginstatus = 'Active', 1, NULL)) AS active_shared
FROM account_keys;

SELECT id, duration, price FROM subscription_plans
WHERE role = 'project' AND plan_type = 'trial' AND status = 'Active'
  AND price = 0 AND duration > 0 ORDER BY id LIMIT 1;
ROLLBACK;
