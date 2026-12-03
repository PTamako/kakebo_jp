-- Preserve the existing primary key, stable alert ID and versioned owner checks.
-- The extra JSON column stores only alert configuration; no ledger rows change.
ALTER TABLE credit_card_spending_alert_settings ADD COLUMN period_config TEXT NOT NULL DEFAULT '{}'
 CHECK(json_valid(period_config) AND json_type(period_config)='object' AND length(period_config)<=18000);
CREATE TRIGGER IF NOT EXISTS trg_credit_card_spending_alert_config_owner
BEFORE UPDATE OF period_config ON credit_card_spending_alert_settings
WHEN NOT EXISTS(SELECT 1 FROM homeflow_identity_links l
 WHERE l.user_id=NEW.owner_user_id AND l.household_id=NEW.household_id AND l.role='owner' AND l.state='active')
BEGIN SELECT RAISE(ABORT,'CREDIT_CARD_ALERT_OWNER_REQUIRED'); END;
INSERT OR IGNORE INTO schema_migrations(version,description)
 VALUES('schema-0114-credit-card-alert-periods','Credit-card alert custom periods, multiple rules and ledger totals');
