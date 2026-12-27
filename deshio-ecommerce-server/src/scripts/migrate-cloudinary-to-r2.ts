import 'dotenv/config';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { DeleteObjectCommand, paginateListObjectsV2 } from '@aws-sdk/client-s3';
import { mongo } from 'mongoose';
import { client, copyImage, ownedImage, publicOrigin, references, required } from './image-assets';

const mode = process.argv[2] || 'preview';
const journal = '.r2-migration/urls.jsonl';

async function migrate(db: mongo.Db) {
  const cloud = required('CLOUDINARY_CLOUD_NAME');
  const targets = new Map<string, string>();
  const rollback = mode === 'rollback' || mode === 'preview-rollback';
  const apply = mode === 'apply' || mode === 'rollback';
  if (rollback) {
    for (const line of readFileSync(journal, 'utf8').split('\n').filter(Boolean)) {
      const entry = JSON.parse(line);
      if (entry.db === db.databaseName && ownedImage(entry.source, cloud) &&
          entry.destination.startsWith(publicOrigin() + '/legacy/')) {
        targets.set(entry.destination, entry.source);
      }
    }
  }
  const s3 = mode === 'apply' ? client() : undefined;
  const unique = new Set<string>();
  let matched = 0, updated = 0, failed = 0;
  for await (const { collection, id, path, url } of references(db)) {
    if (rollback ? !targets.has(url) : !ownedImage(url, cloud)) continue;
    matched++;
    unique.add(url);
    if (!apply) continue;
    let destination = targets.get(url);
    if (!destination && s3) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          destination = await copyImage(s3, url);
          break;
        } catch (error) {
          if (attempt === 3) console.error('Copy failed', collection.collectionName, id, path,
            error instanceof Error ? error.message : 'Unknown error');
          else await delay(attempt * 1000);
        }
      }
      if (destination) {
        // Persist the reverse mapping before committing any reference.
        appendFileSync(journal, JSON.stringify({ db: db.databaseName, source: url, destination }) + '\n',
          { flush: true, mode: 0o600 });
        targets.set(url, destination);
      }
    }
    if (!destination) {
      failed++;
      continue;
    }
    const result = await collection.updateOne({ _id: id, [path]: url }, { $set: { [path]: destination } });
    if (result.modifiedCount) updated++;
    else failed++;
  }
  console.log({ mode, matched, unique: unique.size, updated, failed });
  if (failed) process.exitCode = 1;
}

async function cleanup(db: mongo.Db) {
  const origin = publicOrigin();
  const Bucket = required('R2_BUCKET_NAME');
  const s3 = client();
  const used = new Set<string>();
  for await (const { url } of references(db)) {
    if (url.startsWith(origin + '/')) used.add(new URL(url).pathname.slice(1));
  }
  const cutoff = Date.now() - 7 * 86400000;
  const managed = /^(products|categories|avatars|banners|payment-qr|brand)\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(webp|png|gif)$/;
  for await (const page of paginateListObjectsV2({ client: s3 }, { Bucket })) {
    for (const { Key, LastModified } of page.Contents ?? []) {
      if (!Key || !managed.test(Key) || !LastModified || LastModified.getTime() >= cutoff || used.has(Key)) continue;
      console.log(mode, Key);
      if (mode === 'delete-orphans') await s3.send(new DeleteObjectCommand({ Bucket, Key }));
    }
  }
}

async function main() {
  if (!['preview', 'apply', 'preview-rollback', 'rollback', 'orphans', 'delete-orphans'].includes(mode)) {
    throw new Error('Unknown image command');
  }
  const connection = new mongo.MongoClient(required('MONGODB_URI'));
  try {
    await connection.connect();
    const db = connection.db();
    if (mode === 'apply') mkdirSync('.r2-migration', { recursive: true });
    if (mode === 'orphans' || mode === 'delete-orphans') {
      if (mode === 'delete-orphans' && process.argv[3] !== db.databaseName + '/' + required('R2_BUCKET_NAME')) {
        throw new Error('Confirm the database/bucket pair before deletion');
      }
      await cleanup(db);
    } else await migrate(db);
  } finally {
    await connection.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
