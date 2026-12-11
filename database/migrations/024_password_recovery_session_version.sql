-- JWT đã phát hành có phiên bản mặc định 0. Tăng phiên bản khi đặt lại mật khẩu.
ALTER TABLE users ADD COLUMN session_version INT UNSIGNED NOT NULL DEFAULT 0;
