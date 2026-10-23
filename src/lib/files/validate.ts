// Language: TypeScript
// Server-side validation of uploaded evidence. File type is decided by the file's
// actual bytes (magic numbers), never by its name or the browser-supplied type.
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";

export const ALLOWED_MIME = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"] as const;
export type AllowedMime = (typeof ALLOWED_MIME)[number];

export const EXTENSIONS: Record<AllowedMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/pdf": "pdf",
};

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

/** Detect the real file type from its leading bytes. */
export function sniffMime(bytes: Uint8Array): AllowedMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return "image/png";
  if (bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-") return "application/pdf";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp") {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (HEIF_BRANDS.has(brand)) return brand.startsWith("he") ? "image/heic" : "image/heif";
  }
  return null;
}

/** Normalise a browser-declared MIME type (some browsers send image/jpg or empty). */
export function normaliseDeclaredMime(declared: string, filename: string): AllowedMime | null {
  const d = declared.toLowerCase().trim();
  if (d === "image/jpg" || d === "image/pjpeg") return "image/jpeg";
  if ((ALLOWED_MIME as readonly string[]).includes(d)) return d as AllowedMime;
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const byExt: Record<string, AllowedMime> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif", pdf: "application/pdf" };
  return byExt[ext] ?? null;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Strip path components and unsafe characters from a user-supplied filename. */
export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "document";
  const cleaned = base.replace(/[^\w.\- ()]+/g, "_").replace(/_+/g, "_").trim().slice(0, 120);
  return cleaned || "document";
}

export interface ValidatedFile {
  mime: AllowedMime;
  size: number;
  sha256: string;
  pageCount: number | null;
}

export class FileValidationError extends Error {}

const ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFile|EmbeddedFiles|RichMedia|XFA|SubmitForm|ImportData|GoToR|GoToE)\b/;

/** Undo PDF name escapes such as /J#61vaScript -> /JavaScript. */
function decodeNames(text: string): string {
  return text.replace(/\/[^\s/<>\[\]()]+/g, (n) => n.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))));
}

/**
 * Detect active content that has no place in a receipt or invoice PDF, including
 * escaped names and content hidden inside compressed (Flate) object streams.
 */
function pdfHasActiveContent(bytes: Uint8Array): boolean {
  const buf = Buffer.from(bytes);
  const text = buf.toString("latin1");
  if (ACTIVE.test(decodeNames(text))) return true;
  const streamRe = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  let scanned = 0;
  while ((m = streamRe.exec(text)) && scanned < 2000) {
    scanned += 1;
    const start = m.index + m[0].length;
    const end = text.indexOf("endstream", start);
    if (end < 0) break;
    try {
      const inflated = inflateSync(buf.subarray(start, end), { maxOutputLength: 20 * 1024 * 1024 }).toString("latin1");
      if (ACTIVE.test(decodeNames(inflated))) return true;
    } catch {
      // not a Flate stream (images, fonts, etc.)
    }
    streamRe.lastIndex = end;
  }
  return false;
}

export async function validateUpload(bytes: Uint8Array, declaredMime: string, maxBytes: number): Promise<ValidatedFile> {
  if (bytes.length === 0) throw new FileValidationError("The file is empty.");
  if (bytes.length > maxBytes) {
    throw new FileValidationError(`The file is too large (maximum ${Math.floor(maxBytes / 1024 / 1024)} MB).`);
  }
  const sniffed = sniffMime(bytes);
  if (!sniffed) throw new FileValidationError("Only JPEG, PNG, WebP, HEIC/HEIF photos and PDF documents can be uploaded.");
  const heicFamily = (m: string) => m === "image/heic" || m === "image/heif";
  if (declaredMime && sniffed !== declaredMime && !(heicFamily(sniffed) && heicFamily(declaredMime))) {
    throw new FileValidationError("The file's contents do not match its type.");
  }
  let pageCount: number | null = null;
  if (sniffed === "application/pdf") {
    if (pdfHasActiveContent(bytes)) {
      throw new FileValidationError("This PDF contains scripts or embedded files and cannot be accepted. Please export or print it to a plain PDF.");
    }
    try {
      const { PDFDocument } = await import("pdf-lib");
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      pageCount = doc.getPageCount();
      if (pageCount > 200) throw new FileValidationError("PDFs with more than 200 pages are not accepted.");
    } catch (e) {
      if (e instanceof FileValidationError) throw e;
      pageCount = null; // Valid PDF header but unusual structure: keep the original evidence anyway.
    }
  }
  return { mime: sniffed, size: bytes.length, sha256: sha256Hex(bytes), pageCount };
}
