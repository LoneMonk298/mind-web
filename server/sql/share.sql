-- 阶段4：分享（只读链接）
-- 可重复执行：CREATE TABLE IF NOT EXISTS，不需要先停服务。
-- 用法：mysql -u<用户> -p lonemonk < sql/share.sql

USE `lonemonk`;

CREATE TABLE IF NOT EXISTS `share_links` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `token` VARCHAR(32) NOT NULL COMMENT '分享令牌（24 位 hex）',
  `owner_id` BIGINT UNSIGNED NOT NULL COMMENT '生成者',
  `note_key` VARCHAR(64) NOT NULL COMMENT '来源笔记 id（仅记录，不校验）',
  `title` VARCHAR(200) NOT NULL DEFAULT '' COMMENT '分享标题',
  `content` MEDIUMTEXT NOT NULL COMMENT '只读快照（nodeData JSON，图片已改写成 /api/img/<sha>）',
  `revoked` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1=已撤回',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_token` (`token`),
  KEY `idx_owner` (`owner_id`),
  KEY `idx_live` (`revoked`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记只读分享链接';
