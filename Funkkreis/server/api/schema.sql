-- Funkkreis – Datenbankschema (MySQL 5.7+ / MariaDB 10.3+)
-- Wird beim ersten Aufruf automatisch eingespielt. Alle Zeitstempel sind
-- Unix-Millisekunden (UTC) als BIGINT.

CREATE TABLE IF NOT EXISTS fk_settings (
  k VARCHAR(64) NOT NULL PRIMARY KEY,
  v TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(32) NOT NULL,
  display_name VARCHAR(64) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  about VARCHAR(190) NOT NULL DEFAULT '',
  avatar_file_id INT UNSIGNED NULL,
  is_admin TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_seen BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  UNIQUE KEY uq_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_sessions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL,
  device VARCHAR(120) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  last_used_at BIGINT NOT NULL,
  UNIQUE KEY uq_token (token_hash),
  KEY ix_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_login_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ip VARCHAR(45) NOT NULL,
  created_at BIGINT NOT NULL,
  KEY ix_ip (ip, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_files (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  uploader_id INT UNSIGNED NOT NULL,
  purpose VARCHAR(12) NOT NULL DEFAULT 'message',
  kind VARCHAR(8) NOT NULL DEFAULT 'file',
  storage_name CHAR(40) NOT NULL,
  has_thumb TINYINT(1) NOT NULL DEFAULT 0,
  original_name VARCHAR(255) NOT NULL DEFAULT '',
  mime VARCHAR(100) NOT NULL DEFAULT 'application/octet-stream',
  size BIGINT UNSIGNED NOT NULL DEFAULT 0,
  width INT UNSIGNED NOT NULL DEFAULT 0,
  height INT UNSIGNED NOT NULL DEFAULT 0,
  duration INT UNSIGNED NOT NULL DEFAULT 0,
  status VARCHAR(10) NOT NULL DEFAULT 'uploading',
  created_at BIGINT NOT NULL,
  KEY ix_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_chats (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  type VARCHAR(8) NOT NULL,
  title VARCHAR(80) NOT NULL DEFAULT '',
  about VARCHAR(190) NOT NULL DEFAULT '',
  avatar_file_id INT UNSIGNED NULL,
  direct_key VARCHAR(32) NULL,
  created_by INT UNSIGNED NOT NULL,
  created_at BIGINT NOT NULL,
  last_activity BIGINT NOT NULL,
  UNIQUE KEY uq_direct (direct_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_chat_members (
  chat_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  role VARCHAR(8) NOT NULL DEFAULT 'member',
  joined_at BIGINT NOT NULL,
  last_read_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  last_delivered_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  cleared_before_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  muted TINYINT(1) NOT NULL DEFAULT 0,
  pinned TINYINT(1) NOT NULL DEFAULT 0,
  archived TINYINT(1) NOT NULL DEFAULT 0,
  ptt_listen TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (chat_id, user_id),
  KEY ix_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  chat_id INT UNSIGNED NOT NULL,
  sender_id INT UNSIGNED NOT NULL,
  type VARCHAR(12) NOT NULL DEFAULT 'text',
  body TEXT NOT NULL,
  file_id INT UNSIGNED NULL,
  reply_to_id BIGINT UNSIGNED NULL,
  forwarded TINYINT(1) NOT NULL DEFAULT 0,
  meta TEXT NULL,
  client_id VARCHAR(40) NULL,
  created_at BIGINT NOT NULL,
  edited_at BIGINT NULL,
  deleted_at BIGINT NULL,
  KEY ix_chat (chat_id, id),
  KEY ix_file (file_id),
  UNIQUE KEY uq_client (sender_id, client_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_reactions (
  message_id BIGINT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  emoji VARCHAR(32) NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (message_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_stars (
  user_id INT UNSIGNED NOT NULL,
  message_id BIGINT UNSIGNED NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, message_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_hidden (
  user_id INT UNSIGNED NOT NULL,
  message_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id, message_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  type VARCHAR(24) NOT NULL,
  payload MEDIUMTEXT NOT NULL,
  created_at BIGINT NOT NULL,
  KEY ix_user (user_id, id),
  KEY ix_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_calls (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  chat_id INT UNSIGNED NOT NULL,
  caller_id INT UNSIGNED NOT NULL,
  callee_id INT UNSIGNED NOT NULL,
  video TINYINT(1) NOT NULL DEFAULT 0,
  status VARCHAR(10) NOT NULL DEFAULT 'ringing',
  created_at BIGINT NOT NULL,
  answered_at BIGINT NULL,
  ended_at BIGINT NULL,
  alive_at BIGINT NOT NULL DEFAULT 0,
  KEY ix_callee (callee_id, status),
  KEY ix_caller (caller_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fk_ptt_live (
  file_id INT UNSIGNED NOT NULL PRIMARY KEY,
  chat_id INT UNSIGNED NOT NULL,
  sender_id INT UNSIGNED NOT NULL,
  created_at BIGINT NOT NULL,
  KEY ix_chat (chat_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Geräte, die Web-Push-Benachrichtigungen erhalten (Browser, iPhone-Home-Bildschirm)
CREATE TABLE IF NOT EXISTS fk_push_subs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  session_id INT UNSIGNED NOT NULL,
  endpoint_hash CHAR(64) NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh VARCHAR(120) NOT NULL,
  auth VARCHAR(40) NOT NULL,
  visible_at BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  UNIQUE KEY uq_endpoint (endpoint_hash),
  KEY ix_user (user_id),
  KEY ix_session (session_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Gruppenanrufe: ein Eintrag je Anruf …
CREATE TABLE IF NOT EXISTS fk_group_calls (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  chat_id INT UNSIGNED NOT NULL,
  started_by INT UNSIGNED NOT NULL,
  video TINYINT(1) NOT NULL DEFAULT 0,
  status VARCHAR(10) NOT NULL DEFAULT 'active',
  max_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  ended_at BIGINT NULL,
  KEY ix_chat (chat_id, status),
  KEY ix_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- … und wer gerade daran teilnimmt (Zeile wird beim Auflegen gelöscht)
CREATE TABLE IF NOT EXISTS fk_group_call_members (
  call_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  session_id INT UNSIGNED NOT NULL,
  joined_at BIGINT NOT NULL,
  alive_at BIGINT NOT NULL,
  PRIMARY KEY (call_id, user_id),
  KEY ix_alive (alive_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
