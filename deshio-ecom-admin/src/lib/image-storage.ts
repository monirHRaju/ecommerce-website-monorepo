import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
import sharp from "sharp";

const widths = {
  products: 1600,
  categories: 800,
  banners: 1920,
  avatars: 400,
  brand: 0,
  "payment-qr": 0,
};

type Folder = keyof typeof widths;

export function validFolder(value: unknown): value is Folder {
  return typeof value === "string" && Object.hasOwn(widths, value);
}

export async function prepareImage(file: File, folder: Folder) {
  const image = sharp(Buffer.from(await file.arrayBuffer()), {
    animated: true,
    limitInputPixels: 32_000_000,
    failOn: "warning",
  });
  const { format, pages = 1 } = await image.metadata();
  if (!format || !["jpeg", "png", "webp", "gif"].includes(format) ||
      file.type !== "image/" + format) {
    throw new Error("Unsupported image");
  }

  if (pages > 1) {
    if (format !== "gif" || !widths[folder]) throw new Error("Unsupported animation");
    return { body: await image.gif().toBuffer(), ext: "gif" };
  }

  image.rotate();
  if (!widths[folder]) {
    return { body: await image.png().toBuffer(), ext: "png" };
  }
  const body = await image.resize({ width: widths[folder], withoutEnlargement: true })
    .webp({ quality: 85 }).toBuffer();
  return { body, ext: "webp" };
}

let client: S3Client | undefined;

export async function uploadImage(folder: Folder, { body, ext }: Awaited<ReturnType<typeof prepareImage>>) {
  const provider = process.env.IMAGE_STORAGE || "cloudinary";
  if (provider === "cloudinary") {
    const { v2 } = await import("cloudinary");
    const result = await v2.uploader.upload(
      `data:image/${ext};base64,${body.toString("base64")}`,
      { folder, resource_type: "image" }
    );
    return result.secure_url;
  }

  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, R2_PUBLIC_URL } = process.env;
  if (provider !== "r2" || !R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY ||
      !R2_BUCKET_NAME || !R2_PUBLIC_URL || !/^https:\/\/[\w.-]+\/?$/.test(R2_PUBLIC_URL)) {
    throw new Error("Invalid image storage configuration");
  }

  client ??= new S3Client({
    region: "auto",
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  });
  const key = `${folder}/${randomUUID()}.${ext}`;
  await client.send(new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: key,
    Body: body,
    ContentType: "image/" + ext,
    CacheControl: "public, max-age=31536000, immutable",
  }));
  return new URL(key, R2_PUBLIC_URL).href;
}
