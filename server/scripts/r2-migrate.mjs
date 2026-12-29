/* 存量图片迁到 R2：node scripts/r2-migrate.mjs [--delete-local] [--limit N]
   逐张上传 → 核对 HEAD → （可选）删除本地文件。中断可以重跑，已有的会覆盖写（同 key 幂等）。 */
import '../src/env.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { q } from '../src/db.js';
import { env } from '../src/env.js';
import { r2Enabled, r2Put, r2Head, r2Key } from '../src/r2.js';

const MIME_EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg',
  'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg',
};

const deleteLocal = process.argv.includes('--delete-local');
const limitArg = process.argv.indexOf('--limit');
const limit = limitArg > 0 ? Number(process.argv[limitArg + 1]) || 0 : 0;

if (!r2Enabled()) {
  console.log('R2 未启用，先在 server/.env 配好 R2_ENDPOINT / R2_BUCKET / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY');
  process.exit(2);
}

const rows = await q('SELECT owner_id, sha256, mime, bytes FROM images ORDER BY owner_id, sha256');
console.log(`库里 ${rows.length} 张图${limit ? '，本次只处理前 ' + limit + ' 张' : ''}；删除本地文件：${deleteLocal ? '是' : '否'}`);

let done = 0, skipped = 0, failed = 0, freed = 0, moved = 0;

for (const r of rows) {
  if (limit && done >= limit) break;
  const ext = MIME_EXT[r.mime] || 'png';
  const file = path.join(env.dataDir, 'imgs', String(r.owner_id), r.sha256.slice(0, 2), `${r.sha256}.${ext}`);
  const key = r2Key(r.owner_id, r.sha256, ext);

  let buf = null;
  try { buf = await fsp.readFile(file); } catch { buf = null; }

  if (!buf) {
    if (await r2Head(key)) { skipped++; }   /* 本地已清掉、R2 已有：跳过 */
    else { failed++; console.log('缺文件', r.sha256); }
    continue;
  }

  try {
    const p = await r2Put(key, buf, { mime: r.mime || 'image/png' });
    if (!p.ok) { failed++; console.log('上传失败', r.sha256, p.status, p.message || ''); continue; }
    if (!(await r2Head(key))) { failed++; console.log('校验失败', r.sha256); continue; }
    moved++; freed += buf.length;
    if (deleteLocal) {
      await fsp.unlink(file);
      try { await fsp.rmdir(path.dirname(file)); } catch {}
    }
  } catch (e) {
    failed++;
    console.log('异常', r.sha256, e && e.message);
  }

  done++;
  if (done % 50 === 0) console.log(`  …已处理 ${done}，成功 ${moved}，失败 ${failed}，释放 ${(freed / 1048576).toFixed(1)}MB`);
}

console.log('');
console.log(`完成：上云 ${moved} 张，跳过 ${skipped} 张（R2 已有），失败 ${failed} 张`);
if (deleteLocal) console.log(`本地已删除并释放约 ${(freed / 1048576).toFixed(1)}MB`);
else console.log(`本地尚未删除；确认 R2 正常后再跑一次加 --delete-local 可释放约 ${(freed / 1048576).toFixed(1)}MB`);
