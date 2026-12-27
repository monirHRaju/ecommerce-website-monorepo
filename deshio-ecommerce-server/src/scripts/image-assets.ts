import { createHash } from 'node:crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mongo } from 'mongoose';

export function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error('Missing ' + name);
  return value;
}

export function publicOrigin() {
  const url = required('R2_PUBLIC_URL');
  if (!/^https:\/\/[\w.-]+\/?$/.test(url)) throw new Error('Expected an HTTPS R2_PUBLIC_URL origin');
  return new URL(url).origin;
}

export function client() {
  return new S3Client({
    endpoint: `https://${required('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    region: 'auto',
    credentials: {
      accessKeyId: required('R2_ACCESS_KEY_ID'),
      secretAccessKey: required('R2_SECRET_ACCESS_KEY'),
    },
  });
}

const fields: Record<string, string[]> = {
  products: ['images'],
  categories: ['image'],
  users: ['avatar'],
  homepagesettings: ['banner.image', 'banner.mobileImage'],
  sitesettings: ['logoUrl', 'faviconUrl', 'ogImage'],
  paymentmethods: ['qrImage'],
  orders: ['items.image'],
};

function* strings(value: unknown, path: string): Generator<[string, string]> {
  if (typeof value === 'string') yield [path, value];
  else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      if (key !== '_id') yield* strings(nested, path ? path + '.' + key : key);
    }
  }
}

export async function* references(db: mongo.Db) {
  for (const [name, paths] of Object.entries(fields)) {
    const collection = db.collection(name);
    const projection = Object.fromEntries(paths.map(path => [path, 1]));
    for await (const doc of collection.find({}, { projection })) {
      for (const [path, url] of strings(doc, '')) {
        yield { collection, id: doc._id, path, url };
      }
    }
  }
}

export function ownedImage(url: string, cloud: string) {
  try {
    const parsed = new URL(url);
    return parsed.origin === 'https://res.cloudinary.com' && !parsed.username && !parsed.password &&
      parsed.pathname.startsWith('/' + cloud + '/image/upload/');
  } catch {
    return false;
  }
}

async function download(url: string) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!response.ok || !response.body || !type || !/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) {
    throw new Error('Image unavailable or unsupported');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    size += chunk.length;
    if (size > 25 * 1024 * 1024) {
      await reader.cancel();
      throw new Error('Image exceeds 25 MiB');
    }
    chunks.push(chunk);
  }
  if (!size) throw new Error('Empty image');
  return { type, body: Buffer.concat(chunks) };
}

export async function copyImage(s3: S3Client, source: string) {
  const { body, type } = await download(source);
  const hash = createHash('sha256').update(source).update(body).digest('hex');
  const key = 'legacy/' + hash + '.' + type.slice(6);
  const destination = publicOrigin() + '/' + key;
  await s3.send(new PutObjectCommand({
    Bucket: required('R2_BUCKET_NAME'), Key: key, Body: body, ContentType: type,
    CacheControl: 'public, max-age=31536000, immutable',
  }));
  const delivered = await download(destination);
  if (type !== delivered.type || !body.equals(delivered.body)) throw new Error('CDN verification failed');
  return destination;
}
