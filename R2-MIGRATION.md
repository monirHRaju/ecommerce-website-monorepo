# Deshio image storage

New uploads use Cloudinary until the admin has IMAGE_STORAGE=r2. Both frontends can display both hosts. A failed R2 write returns an error and leaves the existing form URL unchanged.

## Cloudflare

1. Create a dedicated standard R2 bucket per environment. Use only for public images, including staff avatars and payment QR codes. Keep unrelated files and private data out of this bucket.
2. In the bucket settings, connect a custom domain on a Cloudflare-managed zone, for example `cdn.example.com`. Wait for HTTPS to be active. Leave the public development URL off. No browser upload CORS rule is needed.
3. Create an R2 API token with Object Read & Write scoped to this bucket. Save the account ID, access key ID and secret access key in server-side environment settings. Use separate credentials for migration and revoke those when finished.
4. Allow caching of image paths and respect origin Cache-Control. Leave byte-changing CDN transformations off for `/legacy/*` because migration checks exact bytes. Each upload gets a unique key. Replacing a file will not invalidate an old public URL.
5. Set the admin host's request limit above 5 MiB plus multipart overhead. The handler requires Content-Length. Its 30 attempts per minute per staff ID limit is per process. Use edge rate limits as well for multiple instances.

## Deployment

Set `R2_PUBLIC_URL=https://cdn.example.com` in **both Next.js apps before building**. Use an HTTPS origin without a path. Set these additional admin variables using the actual bucket credentials.

```dotenv
R2_ACCOUNT_ID=
R2_BUCKET_NAME=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
IMAGE_STORAGE=cloudinary
```

Keep CLOUDINARY_URL configured during transition. Verify the admin server can reach NEXT_PUBLIC_API_URL and authenticate GET /users/me. Deploy both frontends, switch the admin to IMAGE_STORAGE=r2 and restart or redeploy. Test uploading and saving a product, banner, category, avatar, favicon and QR code. Check existing Cloudinary images, storefront thumbnails, QR scanning and order history. For upload rollback set IMAGE_STORAGE=cloudinary and keep both hosts live.

## Existing images

Run from deshio-ecommerce-server after npm ci. Use a trusted operator environment with MONGODB_URI and CLOUDINARY_CLOUD_NAME (the account segment after res.cloudinary.com). For apply, supply the five R2 variables above including R2_PUBLIC_URL. Express itself needs no storage credentials.

```sh
npm run images
npm run images -- apply
npm run images
```

The first command is read-only. Test against a disposable copy, then back up MongoDB before applying in production. Run one process at a time. Apply reads only HTTPS res.cloudinary.com/<cloud>/image/upload/ references in known image fields. It copies the delivered image, checks the public bytes, journals the mapping under .r2-migration/urls.jsonl and updates only fields still containing the expected URL. Keep this ignored journal backed up and private. Re-run apply to resume. Review failures, including images over 25 MiB, redirects and unsupported formats. Check custom Cloudinary hosts, embedded content and external references separately before retiring Cloudinary.

To undo URL changes with the same journal, database, cloud name and R2_PUBLIC_URL, confirm the original Cloudinary images are still available and run

```sh
npm run images -- preview-rollback
npm run images -- rollback
```

Rollback applies to all matching legacy URLs in the journal, including new orders referencing those copies. It leaves new UUID uploads intact. Keep both providers available through the rollback window. Only after verification remove the old credentials, Cloudinary branch, dependency and hostname allowlist.

## Cleanup

Run `npm run images -- orphans` periodically to preview abandoned and replaced uploads. Only managed UUID keys older than seven days are eligible. Historical orders count as references. Legacy copies are excluded. Confirm the database and bucket match, review external consumers, back up the bucket and pause writes for the whole scan and deletion. With exclusive access run `npm run images -- delete-orphans DATABASE_NAME/BUCKET_NAME`. Deletion is irreversible. Never use a shared bucket or a partial database for cleanup.

[Cloudflare custom domains](https://developers.cloudflare.com/r2/buckets/public-buckets/) · [R2 API credentials](https://developers.cloudflare.com/r2/api/tokens/)
