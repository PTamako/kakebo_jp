-- Owner-only spending alert preferences for ordinary credit cards.
-- This stores settings only; it does not alter ledger entries or balances.
CREATE TABLE IF NOT EXISTS credit_card_spending_alert_settings (
 payment_source TEXT PRIMARY KEY REFERENCES payment_sources(name) ON UPDATE CASCADE ON DELETE CASCADE,
 alert_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16))))
  CHECK(length(alert_id)=32 AND alert_id NOT GLOB '*[^a-f0-9]*'),
 household_id TEXT NOT NULL,
 owner_user_id TEXT NOT NULL REFERENCES homeflow_identity_links(user_id) ON DELETE RESTRICT,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 lower_enabled INTEGER NOT NULL DEFAULT 1 CHECK(lower_enabled IN (0,1)),
 lower_threshold_jpy INTEGER NOT NULL DEFAULT 100000 CHECK(lower_threshold_jpy BETWEEN 0 AND 100000000),
 upper_enabled INTEGER NOT NULL DEFAULT 1 CHECK(upper_enabled IN (0,1)),
 upper_threshold_jpy INTEGER NOT NULL DEFAULT 300000 CHECK(upper_threshold_jpy BETWEEN 0 AND 100000000),
 cycle_start_month INTEGER NOT NULL DEFAULT 10 CHECK(cycle_start_month BETWEEN 1 AND 12),
 cycle_start_day INTEGER NOT NULL DEFAULT 11 CHECK(cycle_start_day BETWEEN 1 AND 31),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
 updated_at INTEGER NOT NULL CHECK(updated_at>0),
 CHECK(enabled=0 OR lower_enabled=1 OR upper_enabled=1),
 CHECK((lower_enabled=0 AND lower_threshold_jpy=0) OR (lower_enabled=1 AND lower_threshold_jpy>0)),
 CHECK((upper_enabled=0 AND upper_threshold_jpy=0) OR (upper_enabled=1 AND upper_threshold_jpy>0)),
 CHECK(lower_enabled=0 OR upper_enabled=0 OR lower_threshold_jpy<upper_threshold_jpy),
 CHECK(cycle_start_day<=CASE cycle_start_month WHEN 2 THEN 29 WHEN 4 THEN 30
  WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30 ELSE 31 END)
);
CREATE INDEX IF NOT EXISTS idx_credit_card_spending_alert_owner
 ON credit_card_spending_alert_settings(household_id,owner_user_id,enabled);
CREATE TRIGGER IF NOT EXISTS trg_credit_card_spending_alert_authorized_insert
BEFORE INSERT ON credit_card_spending_alert_settings
WHEN NOT EXISTS(
 SELECT 1 FROM homeflow_identity_links l
 WHERE l.user_id=NEW.owner_user_id AND l.household_id=NEW.household_id AND l.role='owner' AND l.state='active'
) OR NOT EXISTS(
 SELECT 1 FROM payment_sources p WHERE p.name=NEW.payment_source
 AND p.source_type='standard' AND COALESCE(p.stat_group,'card')='card' AND p.is_archived=0
 AND p.name NOT IN ('現金','その他','其他','ポイント還元')
 AND NOT EXISTS(SELECT 1 FROM family_legacy_owner_claims c
  WHERE c.record_scope='payment_source' AND c.record_key=p.name
   AND (c.household_id<>NEW.household_id OR c.owner_user_id<>NEW.owner_user_id))
)
BEGIN SELECT RAISE(ABORT,'CREDIT_CARD_ALERT_OWNER_REQUIRED'); END;
CREATE TRIGGER IF NOT EXISTS trg_credit_card_spending_alert_identity_immutable
BEFORE UPDATE OF household_id,owner_user_id,alert_id ON credit_card_spending_alert_settings
WHEN NEW.household_id<>OLD.household_id OR NEW.owner_user_id<>OLD.owner_user_id OR NEW.alert_id<>OLD.alert_id
BEGIN SELECT RAISE(ABORT,'CREDIT_CARD_ALERT_OWNER_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_credit_card_spending_alert_authorized_update
BEFORE UPDATE OF enabled,lower_enabled,lower_threshold_jpy,upper_enabled,upper_threshold_jpy,
 cycle_start_month,cycle_start_day,version ON credit_card_spending_alert_settings
WHEN NOT EXISTS(SELECT 1 FROM homeflow_identity_links l
 WHERE l.user_id=NEW.owner_user_id AND l.household_id=NEW.household_id AND l.role='owner' AND l.state='active')
BEGIN SELECT RAISE(ABORT,'CREDIT_CARD_ALERT_OWNER_REQUIRED'); END;
INSERT OR IGNORE INTO schema_migrations(version,description)
 VALUES('schema-0113-credit-card-spending-alerts',
 'Owner-bound credit-card spending thresholds and annual cycle anchor; settings only');
