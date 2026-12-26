-- Existing conversations stay untouched. Status callbacks can arrive before the send response.
CREATE TABLE IF NOT EXISTS whatsapp_admin_chat (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  phone_e164 VARCHAR(24) NOT NULL,
  direction ENUM('inbound','outbound') NOT NULL,
  body TEXT NOT NULL,
  wa_message_id VARCHAR(128) UNIQUE,
  enquirersid INT,
  customer_name VARCHAR(255),
  created_at DATETIME NOT NULL,
  KEY idx_phone_created (phone_e164,created_at),
  KEY idx_enquirers (enquirersid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS whatsapp_message_meta (
  wa_message_id VARCHAR(128) NOT NULL PRIMARY KEY,
  source VARCHAR(48),
  template_name VARCHAR(128),
  media_id VARCHAR(64),
  delivery ENUM('accepted','sent','failed','delivered','read'),
  failure_code INT,
  status_time BIGINT UNSIGNED,
  seen_at DATETIME,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
