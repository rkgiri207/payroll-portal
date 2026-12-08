/**
 * The little of the S3 protocol the app needs from Cloudflare R2: list, read, and a short-lived download link
 * (AWS Signature Version 4). The app's key should be read-only; only the backup job writes.
 */
import { createHash, createHmac } from 'node:crypto';

export interface R2Settings { host: string; region: string; accessKeyId: string; secretAccessKey: string; pathPrefix: string }

const hex = (value: string) => createHash('sha256').update(value).digest('hex');
const hmac = (key: Buffer | string, value: string) => createHmac('sha256', key).update(value).digest();
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** A signed GET address that works for `seconds`. `key` is '' to address the bucket itself (listing). */
export function signedUrl(s: R2Settings, key: string, query: Record<string, string>, seconds: number, now = new Date()): string {
  const stamp = `${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
  const scope = `${stamp.slice(0, 8)}/${s.region}/s3/aws4_request`;
  const path = `${s.pathPrefix}/${key.split('/').map(encode).join('/')}`.replace(/\/{2,}/g, '/');
  const all: Record<string, string> = {
    ...query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${s.accessKeyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(seconds),
    'X-Amz-SignedHeaders': 'host',
  };
  const canonicalQuery = Object.keys(all).sort().map(k => `${encode(k)}=${encode(all[k]!)}`).join('&');
  const request = ['GET', path, canonicalQuery, `host:${s.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, hex(request)].join('\n');
  const signingKey = [stamp.slice(0, 8), s.region, 's3', 'aws4_request'].reduce<Buffer | string>((k, part) => hmac(k, part), `AWS4${s.secretAccessKey}`);
  return `https://${s.host}${path}?${canonicalQuery}&X-Amz-Signature=${hmac(signingKey, toSign).toString('hex')}`;
}
