import { NextRequest, NextResponse } from "next/server";
import { prepareImage, uploadImage, validFolder } from "@/lib/image-storage";

const maxSize = 5 * 1024 * 1024;
const attempts = new Map<string, number>();
let resetAt = 0;

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(req: NextRequest) {
  const token = req.cookies.get("admin_token")?.value;
  if (!token) return error(401, "Sign in to upload images");
  if (req.headers.get("sec-fetch-site") === "cross-site") return error(403, "Forbidden");

  try {
    const base = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:5001/api/v1")
      .trim().replace(/\/+$/, "");
    const api = base.endsWith("/api/v1") ? base : base + "/api/v1";
    const response = await fetch(api + "/users/me", {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401) return error(401, "Session expired");
    if (!response.ok) return error(403, "Unable to verify access");
    const { data } = await response.json();
    if (!data?._id || !["admin", "super-admin"].includes(data.role)) {
      return error(403, "Staff access required");
    }
    if (Date.now() >= resetAt) {
      attempts.clear();
      resetAt = Date.now() + 60000;
    }
    const count = attempts.get(data._id) ?? 0;
    if (count >= 30) return error(429, "Too many uploads. Try again in a minute.");
    attempts.set(data._id, count + 1);
  } catch {
    return error(503, "Cannot verify access right now");
  }

  const length = Number(req.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0) return error(411, "Content length required");
  if (length > maxSize + 65536) return error(413, "Max file size is 5 MB");
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const folder = form?.get("folder");
  if (!(file instanceof File) || !file.size || !validFolder(folder)) {
    return error(400, "Invalid file or folder");
  }
  if (file.size > maxSize) return error(413, "Max file size is 5 MB");
  const image = await prepareImage(file, folder).catch(() => null);
  if (!image) return error(400, "Invalid or unsupported image");
  try {
    return NextResponse.json({ url: await uploadImage(folder, image) });
  } catch (err) {
    console.error("Image upload failed", err instanceof Error ? err.name : "Unknown error");
    return error(502, "Upload failed. Please try again.");
  }
}
