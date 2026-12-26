CREATE TABLE IF NOT EXISTS whatsapp_agent_threads (
 phone VARCHAR(24) PRIMARY KEY,
 mode ENUM('manual','automatic','inherit') NOT NULL DEFAULT 'inherit',
 audience ENUM('auto','partner','customer') NOT NULL DEFAULT 'auto',
 revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
 pending JSON,
 notice VARCHAR(255),
 updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS whatsapp_agent_jobs (
 chat_id BIGINT PRIMARY KEY,
 phone VARCHAR(24) NOT NULL,
 revision BIGINT UNSIGNED NOT NULL,
 global_revision BIGINT UNSIGNED NOT NULL,
 state ENUM('waiting','working','done','failed') NOT NULL DEFAULT 'waiting',
 updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX work (state, updated_at),
 INDEX thread (phone,state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS whatsapp_partner_welcomes (
 partner_role VARCHAR(20) NOT NULL,
 partner_id BIGINT NOT NULL,
 state ENUM('sending','accepted','failed') NOT NULL DEFAULT 'sending',
 updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY (partner_role,partner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
