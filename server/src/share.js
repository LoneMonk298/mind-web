/**
 * 分享：把一篇笔记导出的快照存成一条只读链接。
 *
 * - 生成：POST /api/share      （登录；body: {noteKey, title, content}）
 * - 读取：GET  /api/share/:token（公开，免登录；只读快照）
 * - 撤回：DELETE /api/share/:token（登录，且必须是自己的分享）
 * - 列表：GET  /api/shares    （登录，看自己生成过的链接）
 *
 * 快照里的图片已经由前端改写成 /api/img/<sha>，所以 /api/img/:sha 需要允许
 * 「匿名但被某条未撤回分享引用」的访问（在 objects.js 里判定）。
 */
import crypto from 'node:crypto';
import { q } from './db.js';

const KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const TOKEN_RE = /^[a-f0-9]{24}$/;
const MAX_CONTENT = 12 * 1024 * 1024;

export function registerShareRoutes(app, { fail, requireUser }) {
  app.post('/api/share', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;

    const body = req.body || {};
    const noteKey = String(body.noteKey || '');
    if (!KEY_RE.test(noteKey)) return fail(reply, 400, 'bad_key', '笔记标识不合法');

    let content = body.content;
    if (typeof content !== 'string') content = JSON.stringify(content || {});
    if (!content || content.length < 2) return fail(reply, 400, 'content_required', '缺少笔记内容');
    if (content.length > MAX_CONTENT) return fail(reply, 413, 'content_too_large', '分享内容超过 12MB，先精简图片再分享');

    const title = String(body.title || '').slice(0, 200);
    const token = crypto.randomBytes(12).toString('hex');

    await q('INSERT INTO share_links (token, owner_id, note_key, title, content) VALUES (?, ?, ?, ?, ?)', [
      token,
      user.id,
      noteKey,
      title,
      content,
    ]);

    return { ok: true, token, url: `/notes/share.html?t=${token}` };
  });

  app.get('/api/shares', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const rows = await q(
      `SELECT token, note_key, title, CHAR_LENGTH(content) AS bytes, revoked, created_at
         FROM share_links WHERE owner_id = ? ORDER BY id DESC LIMIT 100`,
      [user.id],
    );
    return {
      ok: true,
      shares: rows.map((r) => ({
        token: r.token,
        noteKey: r.note_key,
        title: r.title,
        bytes: Number(r.bytes),
        revoked: !!Number(r.revoked),
        createdAt: r.created_at,
      })),
    };
  });

  app.get('/api/share/:token', async (req, reply) => {
    const token = String(req.params.token || '');
    if (!TOKEN_RE.test(token)) return fail(reply, 400, 'bad_token', '分享链接不合法');
    const rows = await q(
      'SELECT title, content, created_at FROM share_links WHERE token = ? AND revoked = 0 LIMIT 1',
      [token],
    );
    if (!rows.length) return fail(reply, 404, 'not_found', '这条分享已失效或被撤回');
    reply.header('Cache-Control', 'no-store');
    return { ok: true, title: rows[0].title, createdAt: rows[0].created_at, content: rows[0].content };
  });

  app.delete('/api/share/:token', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const token = String(req.params.token || '');
    if (!TOKEN_RE.test(token)) return fail(reply, 400, 'bad_token', '分享链接不合法');
    const rows = await q('SELECT id FROM share_links WHERE token = ? AND owner_id = ? LIMIT 1', [token, user.id]);
    if (!rows.length) return fail(reply, 404, 'not_found', '没有这条分享');
    await q('UPDATE share_links SET revoked = 1 WHERE id = ?', [rows[0].id]);
    return { ok: true };
  });
}


/** 启动时自建分享表：老库不用手动跑 SQL，稀有失败只记日志、不影响其它接口 */
export async function ensureShareTable() {
  await q(`CREATE TABLE IF NOT EXISTS share_links (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    token VARCHAR(32) NOT NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    note_key VARCHAR(64) NOT NULL,
    title VARCHAR(200) NOT NULL DEFAULT '',
    content MEDIUMTEXT NOT NULL,
    revoked TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_token (token),
    KEY idx_owner (owner_id),
    KEY idx_live (revoked)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}
