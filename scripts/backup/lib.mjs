/** Pieces of the nightly backup that need no network: naming, encryption and which old copies to remove. */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

const MAGIC = Buffer.from('PPBK1');
const HEADER = MAGIC.length + 16 + 12;
const TAG = 16;
const keyFrom = (passphrase, salt) => scryptSync(passphrase, salt, 32, { N: 2 ** 15, maxmem: 64 * 1024 * 1024 });

/** File layout: "PPBK1", 16 bytes of salt, 12 of IV, the AES-256-GCM data, 16 bytes of tag. */
export async function encryptFile(from, to, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(passphrase, salt), iv);
  const out = createWriteStream(to);
  out.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(createReadStream(from), cipher, out, { end: false });
  await new Promise((resolve, reject) => { out.on('error', reject); out.end(cipher.getAuthTag(), resolve); });
}

export async function decryptFile(from, to, passphrase) {
  const { size } = await stat(from);
  if (size < HEADER + TAG) throw new Error('This is not a backup file.');
  const handle = await open(from, 'r');
  const header = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  try {
    await handle.read(header, 0, HEADER, 0);
    await handle.read(tag, 0, TAG, size - TAG);
  } finally {
    await handle.close();
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('This is not a backup file.');
  const salt = header.subarray(MAGIC.length, MAGIC.length + 16);
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(passphrase, salt), header.subarray(MAGIC.length + 16));
  decipher.setAuthTag(tag);
  const body = size - TAG > HEADER
    ? createReadStream(from, { start: HEADER, end: size - TAG - 1 })
    : (async function* () {})();
  await pipeline(body, decipher, createWriteStream(to));
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** 2026-12-08T19-30-00Z-nightly: sorts by time and is safe in a file name. */
export const backupId = (when, kind) => `${when.toISOString().slice(0, 19).replace(/:/g, '-')}Z-${kind}`;

const DAY = 86_400_000;
const istMonth = iso => new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 7);

/**
 * Which backups to remove: keep everything from the last 30 days, and the first good copy of each of the
 * last 12 months (India time). The newest good copy is never removed, however old.
 */
export function expired(manifests, now = new Date()) {
  const good = manifests.filter(m => m.status === 'OK').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const firstOfMonth = new Map();
  for (const m of good) if (!firstOfMonth.has(istMonth(m.createdAt))) firstOfMonth.set(istMonth(m.createdAt), m.id);
  const oldestMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 7);
  const keep = new Set([...firstOfMonth].filter(([month]) => month >= oldestMonth).map(([, id]) => id));
  if (good.length) keep.add(good.at(-1).id);
  return manifests.filter(m => !keep.has(m.id) && now - Date.parse(m.createdAt) > 30 * DAY).map(m => m.id);
}

/** Error text that is safe to store and show: no connection strings, keys or long dumps. */
export function safeReason(error, secrets = []) {
  let text = String(error?.message ?? error);
  for (const secret of secrets) if (secret) text = text.split(secret).join('[hidden]');
  text = text.replace(/postgres(ql)?:\/\/\S+/gi, '[hidden]');
  // A failed command reports its long command line first and the real reason after it. Keep the start of the
  // command and the reason, so the reason is never the part that is cut off.
  const lines = text.split('\n');
  if (/^Command failed:/.test(lines[0]) && lines.length > 1) text = `${lines[0].slice(0, 70)} ... ${lines.slice(1).join(' ')}`;
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > 400 ? `${text.slice(0, 120)} ... ${text.slice(-270)}` : text;
}
