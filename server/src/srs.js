/**
 * 卡片复习进度（SRS/FSRS）跟账号走 + 复习日志（以后拿自己的数据训练参数用）。
 *
 * - 读状态：GET  /api/srs/state?deck=<deckId>
 * - 写状态：POST /api/srs/state   body { deck, items:[{id,S,D,due,reps,lapses,ivl,last}], logs:[...] }
 * - 读日志：GET  /api/srs/logs?deck=<deckId>&limit=200
 *
 * 排期仍由前端算（离线也能复习）；服务端只做账号级存档和合并，同卡以 last 新者为准。
 */
import { q } from './db.js';

const DECK_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const CARD_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_ITEMS = 2000;
const MAX_LOGS = 2000;

function num(v, min, max, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}
function dateStr(v) {
  const s = String(v || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

export function registerSrsRoutes(app, { fail, requireUser }) {
  app.get('/api/srs/state', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const deck = String((req.query && req.query.deck) || '');
    if (!DECK_RE.test(deck)) return fail(reply, 400, 'bad_deck', '卡组标识不合法');
    const rows = await q(
      `SELECT card_id, s_value, d_value, due, reps, lapses, ivl, last_review
         FROM srs_state WHERE user_id = ? AND deck_id = ?`,
      [user.id, deck],
    );
    reply.header('Cache-Control', 'no-store');
    return {
      ok: true,
      deck,
      items: rows.map((r) => ({
        id: r.card_id,
        S: Number(r.s_value),
        D: Number(r.d_value),
        due: r.due ? String(r.due).slice(0, 10) : '',
        reps: Number(r.reps),
        lapses: Number(r.lapses),
        ivl: Number(r.ivl),
        last: r.last_review ? String(r.last_review).slice(0, 10) : '',
      })),
    };
  });

  app.get('/api/srs/logs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const deck = String((req.query && req.query.deck) || '');
    if (!DECK_RE.test(deck)) return fail(reply, 400, 'bad_deck', '卡组标识不合法');
    const limit = Math.min(500, Math.max(1, num(req.query && req.query.limit, 1, 500, 200)));
    const rows = await q(
      `SELECT card_id, grade, reviewed_at, elapsed, s_before, d_before, s_after, d_after, ivl
         FROM srs_log WHERE user_id = ? AND deck_id = ? ORDER BY id DESC LIMIT ?`,
      [user.id, deck, limit],
    );
    reply.header('Cache-Control', 'no-store');
    return {
      ok: true,
      deck,
      logs: rows.map((r) => ({
        id: r.card_id,
        grade: Number(r.grade),
        at: r.reviewed_at ? String(r.reviewed_at).slice(0, 10) : '',
        elapsed: Number(r.elapsed),
        s0: Number(r.s_before), d0: Number(r.d_before),
        s1: Number(r.s_after), d1: Number(r.d_after),
        ivl: Number(r.ivl),
      })),
    };
  });

  app.post('/api/srs/state', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const body = req.body || {};
    const deck = String(body.deck || '');
    if (!DECK_RE.test(deck)) return fail(reply, 400, 'bad_deck', '卡组标识不合法');
    const items = Array.isArray(body.items) ? body.items : [];
    const logs = Array.isArray(body.logs) ? body.logs : [];
    if (items.length > MAX_ITEMS) return fail(reply, 413, 'too_many_items', '一次最多提交 2000 张');
    if (logs.length > MAX_LOGS) return fail(reply, 413, 'too_many_logs', '一次最多提交 2000 条日志');

    let saved = 0, logged = 0;
    for (const it of items) {
      const id = String((it && it.id) || '');
      if (!CARD_RE.test(id)) continue;
      const last = dateStr(it.last);
      if (!last) continue;                       /* 没有复习日期就没有合并依据，跳过 */
      const S = num(it.S, 0.05, 36500, 1);
      const D = num(it.D, 1, 10, 5);
      const due = dateStr(it.due) || last;
      const reps = Math.max(0, Math.floor(num(it.reps, 0, 100000, 0)));
      const lapses = Math.max(0, Math.floor(num(it.lapses, 0, 100000, 0)));
      const ivl = Math.max(0, Math.floor(num(it.ivl, 0, 36500, 0)));
      /* 同一张卡以 last 更新的一方为准；重复提交同一天不会互相覆盖 */
      await q(
        `INSERT INTO srs_state (user_id, deck_id, card_id, s_value, d_value, due, reps, lapses, ivl, last_review)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           s_value   = IF(VALUES(last_review) >= last_review, VALUES(s_value),   s_value),
           d_value   = IF(VALUES(last_review) >= last_review, VALUES(d_value),   d_value),
           due       = IF(VALUES(last_review) >= last_review, VALUES(due),       due),
           reps      = IF(VALUES(last_review) >= last_review, VALUES(reps),      reps),
           lapses    = IF(VALUES(last_review) >= last_review, VALUES(lapses),    lapses),
           ivl       = IF(VALUES(last_review) >= last_review, VALUES(ivl),       ivl),
           last_review = GREATEST(last_review, VALUES(last_review))`,
        [user.id, deck, id, S, D, due, reps, lapses, ivl, last],
      );
      saved += 1;
    }

    for (const lg of logs) {
      const id = String((lg && lg.id) || '');
      const at = dateStr(lg && lg.at);
      if (!CARD_RE.test(id) || !at) continue;
      const grade = Math.max(1, Math.min(4, Math.floor(num(lg.grade, 1, 4, 3))));
      await q(
        `INSERT INTO srs_log (user_id, deck_id, card_id, grade, reviewed_at, elapsed, s_before, d_before, s_after, d_after, ivl)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          user.id, deck, id, grade, at,
          Math.max(0, Math.floor(num(lg.elapsed, 0, 36500, 0))),
          num(lg.s0, 0, 100, 0), num(lg.d0, 0, 10, 0),
          num(lg.s1, 0, 36500, 0), num(lg.d1, 0, 10, 0),
          Math.max(0, Math.floor(num(lg.ivl, 0, 36500, 0))),
        ],
      );
      logged += 1;
    }

    return { ok: true, saved, logged };
  });
}

/** 启动时自建表：老库不用手动跑 SQL */
export async function ensureSrsTable() {
  await q(`CREATE TABLE IF NOT EXISTS srs_state (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    deck_id VARCHAR(64) NOT NULL,
    card_id VARCHAR(128) NOT NULL,
    s_value DECIMAL(10,4) NOT NULL DEFAULT 1,
    d_value DECIMAL(6,3) NOT NULL DEFAULT 5,
    due DATE NOT NULL,
    reps INT UNSIGNED NOT NULL DEFAULT 0,
    lapses INT UNSIGNED NOT NULL DEFAULT 0,
    ivl INT UNSIGNED NOT NULL DEFAULT 0,
    last_review DATE NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_card (user_id, deck_id, card_id),
    KEY idx_due (user_id, deck_id, due)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await q(`CREATE TABLE IF NOT EXISTS srs_log (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    deck_id VARCHAR(64) NOT NULL,
    card_id VARCHAR(128) NOT NULL,
    grade TINYINT UNSIGNED NOT NULL,
    reviewed_at DATE NOT NULL,
    elapsed INT UNSIGNED NOT NULL DEFAULT 0,
    s_before DECIMAL(10,4) NOT NULL DEFAULT 0,
    d_before DECIMAL(6,3) NOT NULL DEFAULT 0,
    s_after DECIMAL(10,4) NOT NULL DEFAULT 0,
    d_after DECIMAL(6,3) NOT NULL DEFAULT 0,
    ivl INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_user_deck (user_id, deck_id, reviewed_at),
    KEY idx_card (user_id, deck_id, card_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}
