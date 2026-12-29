/* R2 连通性自检：node scripts/r2-selftest.mjs
   会真的往桶里写一个 1KB 的假图，做完立刻删掉，用来验证 SigV4 签名、桶名、权限都对。 */
import '../src/env.js';
import crypto from 'node:crypto';
import { r2Enabled, r2PublicEnabled, r2Put, r2Head, r2GetBuf, r2Delete, r2Key, r2PublicUrl } from '../src/r2.js';

const fakeSha = crypto.randomBytes(32).toString('hex');
const key = r2Key('selftest', fakeSha, 'png');
const buf = Buffer.alloc(1024, 7);

if (!r2Enabled()) {
  console.log('R2 未启用：.env 里 R2_ENDPOINT / R2_BUCKET / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY 至少缺一项');
  process.exit(2);
}

console.log('key =', key);
console.log('public url =', r2PublicEnabled() ? r2PublicUrl(key) : '(未配 R2_PUBLIC_BASE，读图会走服务端转发)');

const put = await r2Put(key, buf, { mime: 'image/png' });
console.log('PUT  ->', put.ok ? 'OK' : `FAIL ${put.status} ${put.message || ''}`);
if (!put.ok) process.exit(1);

const exists = await r2Head(key);
console.log('HEAD ->', exists ? 'OK' : 'FAIL');

const got = await r2GetBuf(key);
console.log('GET  ->', got ? `OK (${got.length} bytes)` : 'FAIL');
if (got && !got.equals(buf)) console.log('内容不一致，请检查是否写到了别的桶');

const del = await r2Delete(key);
console.log('DELETE ->', del ? 'OK' : 'FAIL');
console.log('结果:', put.ok && exists && got && del ? '全部通过，可以开启 R2' : '有步骤失败，先不要切 R2');
