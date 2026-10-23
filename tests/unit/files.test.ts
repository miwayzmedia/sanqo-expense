// Language: TypeScript — upload validation by content, not by name
import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { deflateSync } from "node:zlib";
import { FileValidationError, normaliseDeclaredMime, safeFilename, sha256Hex, sniffMime, validateUpload } from "@/lib/files/validate";

const MB = 1024 * 1024;

async function pdf(pages: number, extra = ""): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage();
  const bytes = await d.save({ useObjectStreams: false });
  return extra ? new Uint8Array([...bytes, ...Buffer.from(extra)]) : bytes;
}

describe("sniffMime", () => {
  it("detects JPEG, PNG, PDF and HEIC by magic bytes", async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#fff" } }).png().toBuffer();
    const jpg = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    expect(sniffMime(png)).toBe("image/png");
    expect(sniffMime(jpg)).toBe("image/jpeg");
    expect(sniffMime(await pdf(1))).toBe("application/pdf");
    expect(sniffMime(new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypheic")]))).toBe("image/heic");
    expect(sniffMime(new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypmif1")]))).toBe("image/heif");
    expect(sniffMime(Buffer.from("<html><script>"))).toBeNull();
  });
  it("normalises browser-declared types", () => {
    expect(normaliseDeclaredMime("image/jpg", "a.jpg")).toBe("image/jpeg");
    expect(normaliseDeclaredMime("", "IMG_1.HEIC")).toBe("image/heic");
    expect(normaliseDeclaredMime("application/zip", "a.zip")).toBeNull();
  });
});

describe("validateUpload", () => {
  it("accepts a multipage PDF and counts pages", async () => {
    const v = await validateUpload(await pdf(3), "application/pdf", 15 * MB);
    expect(v).toMatchObject({ mime: "application/pdf", pageCount: 3 });
    expect(v.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
  it("rejects files whose content does not match the declared type", async () => {
    await expect(validateUpload(await pdf(1), "image/jpeg", 15 * MB)).rejects.toThrow(/do not match/);
  });
  it("rejects unknown content, empty and oversize files", async () => {
    await expect(validateUpload(Buffer.from("plain text"), "application/pdf", 15 * MB)).rejects.toBeInstanceOf(FileValidationError);
    await expect(validateUpload(new Uint8Array(), "image/png", 15 * MB)).rejects.toThrow(/empty/);
    await expect(validateUpload(await pdf(1), "application/pdf", 10)).rejects.toThrow(/too large/);
  });
  it("rejects PDFs with JavaScript or embedded files", async () => {
    await expect(validateUpload(await pdf(1, "\n<< /S /JavaScript /JS (app.alert(1)) >>"), "application/pdf", 15 * MB)).rejects.toThrow(/scripts/);
    await expect(validateUpload(await pdf(1, "\n<< /Type /EmbeddedFile >>"), "application/pdf", 15 * MB)).rejects.toThrow(/scripts/);
    // Escaped names and compressed object streams are inspected too
    await expect(validateUpload(await pdf(1, "\n<< /S /J#61vaScript /JS (x) >>"), "application/pdf", 15 * MB)).rejects.toThrow(/scripts/);
    const hidden = deflateSync(Buffer.from("<< /S /JavaScript /JS (app.alert(1)) >>"));
    const withStream = Buffer.concat([Buffer.from(await pdf(1)), Buffer.from("\n9 0 obj << /Filter /FlateDecode >> stream\n", "latin1"), hidden, Buffer.from("\nendstream endobj\n", "latin1")]);
    await expect(validateUpload(withStream, "application/pdf", 15 * MB)).rejects.toThrow(/scripts/);
  });
  it("hashes identically for identical bytes (duplicate detection)", () => {
    expect(sha256Hex(Buffer.from("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("sanitises filenames", () => {
    expect(safeFilename("../../etc/passwd")).toBe("passwd");
    expect(safeFilename("C:\\Users\\me\\receipt <1>.jpg")).toBe("receipt _1_.jpg");
    expect(safeFilename("")).toBe("document");
  });
});
