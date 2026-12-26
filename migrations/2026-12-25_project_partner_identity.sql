-- One-time MySQL migration. Pause project partner writes during installation.
-- Keep all pre-existing accounts. A shared key stays reserved until its last
-- owner changes it or is deleted. InnoDB rolls back reservations with the write.
CREATE TABLE projectpartner_identity (
  kind ENUM('email','mobile') NOT NULL,
  identifier VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  owners INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (kind,identifier)
) ENGINE=InnoDB;

INSERT INTO projectpartner_identity (kind,identifier,owners)
SELECT 'email', LOWER(TRIM(email)), COUNT(*) FROM projectpartner
WHERE NULLIF(TRIM(email),'') IS NOT NULL GROUP BY LOWER(TRIM(email));

INSERT INTO projectpartner_identity (kind,identifier,owners)
SELECT 'mobile', TRIM(contact), COUNT(*) FROM projectpartner GROUP BY TRIM(contact);

DELIMITER $$
CREATE TRIGGER projectpartner_reserve AFTER INSERT ON projectpartner FOR EACH ROW
BEGIN
  INSERT INTO projectpartner_identity(kind,identifier) VALUES ('mobile',TRIM(NEW.contact));
  IF NULLIF(TRIM(NEW.email),'') IS NOT NULL THEN
    INSERT INTO projectpartner_identity(kind,identifier) VALUES ('email',LOWER(TRIM(NEW.email)));
  END IF;
END$$

CREATE TRIGGER projectpartner_change AFTER UPDATE ON projectpartner FOR EACH ROW
BEGIN
  IF NOT (TRIM(OLD.contact) <=> TRIM(NEW.contact)) THEN
    INSERT INTO projectpartner_identity(kind,identifier) VALUES ('mobile',TRIM(NEW.contact));
    UPDATE projectpartner_identity SET owners=owners-1 WHERE kind='mobile' AND identifier=TRIM(OLD.contact);
    DELETE FROM projectpartner_identity WHERE kind='mobile' AND identifier=TRIM(OLD.contact) AND owners=0;
  END IF;
  IF NOT (LOWER(TRIM(OLD.email)) <=> LOWER(TRIM(NEW.email))) THEN
    IF NULLIF(TRIM(NEW.email),'') IS NOT NULL THEN
      INSERT INTO projectpartner_identity(kind,identifier) VALUES ('email',LOWER(TRIM(NEW.email)));
    END IF;
    UPDATE projectpartner_identity SET owners=owners-1 WHERE kind='email' AND identifier=LOWER(TRIM(OLD.email));
    DELETE FROM projectpartner_identity WHERE kind='email' AND identifier=LOWER(TRIM(OLD.email)) AND owners=0;
  END IF;
END$$

CREATE TRIGGER projectpartner_release AFTER DELETE ON projectpartner FOR EACH ROW
BEGIN
  UPDATE projectpartner_identity SET owners=owners-1 WHERE kind='mobile' AND identifier=TRIM(OLD.contact);
  DELETE FROM projectpartner_identity WHERE kind='mobile' AND identifier=TRIM(OLD.contact) AND owners=0;
  UPDATE projectpartner_identity SET owners=owners-1 WHERE kind='email' AND identifier=LOWER(TRIM(OLD.email));
  DELETE FROM projectpartner_identity WHERE kind='email' AND identifier=LOWER(TRIM(OLD.email)) AND owners=0;
END$$
DELIMITER ;
