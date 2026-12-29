import crypto from 'node:crypto';

/* Cloudflare R2（S3 兼容）最小客户端：只用 Node 内置 crypto + fetch，不引第三方依赖。
   只用得上 PUT / HEAD / GET，所以手写 SigV4，比装 @aws-sdk/client-s3 轻得多
   （服务器带宽紧张时 npm install 大包很容易失败）。

   .env 里配齐这四项才算启用：
     R2_ENDPOINT=https://<账号ID>.r2.cloudflarestorage.com
     R2_BUCKET=mind-imgs
     R2_ACCESS_KEY_ID=...
     R2_SECRET_ACCESS_KEY=...
   想让浏览器直接回源到 R2（推荐，图片流量不再走隧道）再加：
     R2_PUBLIC_BASE=https://pub-xxxx.r2.dev   （或绑定的自定义域名，如 https://img.lonemonk.xyz）
*/

export const r2cfg = {
  endpoint: (process.env.R2_ENDPOINT || '').replace(/\/+$/, ''),
  bucket: process.env.R2_BUCKET || '',
  ak: process.env.R2_ACCESS_KEY_ID || '',
  sk: process.env.R2_SECRET_ACCESS_KEY || '',
  publicBase: (process.env.R2_PUBLIC_BASE || '').replace(/\/+$/, ''),
  prefix: (process.env.R2_PREFIX || 'imgs').replace(/^\/+|\/+$/g, ''),
  region: process.env.R2_REGION || 'auto',
};

export function r2Enabled() {
  return !!(r2cfg.endpoint && r2cfg.bucket && r2cfg.ak && r2cfg.sk) && typeof fetch === 'function';
}
export function r2PublicEnabled() {
  return r2Enabled() && !!r2cfg.publicBase;
}
/* 是否让浏览器直接回源 R2（省隧道流量）。默认关：走服务端转发，
   行为和服务端本地磁盘时完全一样，不会因为跨域/CORS 配置不全导致图片挂掉。 */
export function r2DirectEnabled() {
  return r2PublicEnabled() && String(process.env.R2_DIRECT || '0') === '1';
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sha256hex = (x) => crypto.createHash('sha256').update(x).digest('hex');
const uriEncode = (s) =>
  encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** 对象键：imgs/<owner>/<sha前2位>/<sha>.<ext>（和本地落盘结构一致，方便迁移比对） */
export function r2Key(ownerId, sha, ext) {
  const head = r2cfg.prefix ? r2cfg.prefix + '/' : '';
  return head + uriEncode(ownerId) + '/' + sha.slice(0, 2) + '/' + sha + '.' + (ext || 'png');
}

export function r2PublicUrl(key) {
  if (!r2cfg.publicBase) return '';
  return r2cfg.publicBase + '/' + String(key).split('/').map(uriEncode).join('/');
}

function buildAuth(method, key, bodyHash) {
  const host = new URL(r2cfg.endpoint).host;
  const canonicalPath = ('/' + r2cfg.bucket + '/' + key).split('/').map(uriEncode).join('/');
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const day = amzDate.slice(0, 8);
  const canonicalHeaders =
    'host:' + host + '\n' +
    'x-amz-content-sha256:' + bodyHash + '\n' +
    'x-amz-date:' + amzDate + '\n';
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest =
    method + '\n' + canonicalPath + '\n' + '' + '\n' + canonicalHeaders + '\n' + signedHeaders + '\n' + bodyHash;
  const scope = day + '/' + r2cfg.region + '/s3/aws4_request';
  const stringToSign =
    'AWS4-HMAC-SHA256\n' + amzDate + '\n' + scope + '\n' + sha256hex(canonicalRequest);
  const kDate = hmac('AWS4' + r2cfg.sk, day);
  const kRegion = hmac(kDate, r2cfg.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return {
    url: r2cfg.endpoint + canonicalPath,
    headers: {
      host,
      'x-amz-content-sha256': bodyHash,
      'x-amz-date': amzDate,
      authorization:
        'AWS4-HMAC-SHA256 Credential=' + r2cfg.ak + '/' + scope +
        ', SignedHeaders=' + signedHeaders + ', Signature=' + signature,
    },
  };
}

async function send(method, key, opts = {}) {
  const body = opts.body || Buffer.alloc(0);
  const bodyHash = sha256hex(body);
  const a = buildAuth(method, key, bodyHash);
  const headers = { ...a.headers };
  if (opts.contentType) headers['content-type'] = opts.contentType;
  if (opts.cacheControl) headers['cache-control'] = opts.cacheControl;
  const res = await fetch(a.url, { method, headers, body: method === 'PUT' ? body : undefined });
  return res;
}

/** 上传对象；对象元数据里带一年 immutable 缓存头，浏览器自己缓存 */
export async function r2Put(key, buf, { mime = 'image/png', cacheControl } = {}) {
  const cc = cacheControl || 'public, max-age=31536000, immutable';
  const res = await send('PUT', key, { body: buf, contentType: mime, cacheControl: cc });
  if (!res.ok) {
    let text = '';
    try { text = (await res.text()).slice(0, 300); } catch {}
    return { ok: false, status: res.status, message: text };
  }
  _exists.delete(key);
  return { ok: true, status: res.status };
}

/* 存在性缓存：避免每次读图都多一次 HEAD（10 分钟有效） */
const _exists = new Map();
const EXISTS_TTL = 10 * 60 * 1000;

export async function r2Head(key) {
  if (!r2Enabled()) return false;
  const hit = _exists.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  let value = false;
  try {
    const res = await send('HEAD', key);
    value = !!res.ok;
  } catch {
    value = false;
  }
  _exists.set(key, { value, until: Date.now() + EXISTS_TTL });
  return value;
}

/** 取整块二进制（gather / 无法直链时用）。公共域名可用时走匿名 GET，不签名、更快 */
export async function r2GetBuf(key) {
  if (!r2Enabled()) return null;
  try {
    if (r2cfg.publicBase) {
      const res = await fetch(r2PublicUrl(key));
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      return null;
    }
    const res = await send('GET', key);
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

export async function r2Delete(key) {
  if (!r2Enabled()) return false;
  try {
    const res = await send('DELETE', key);
    _exists.delete(key);
    return !!res.ok || res.status === 404;
  } catch {
    return false;
  }
}
