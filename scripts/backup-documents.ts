// Language: TypeScript (Node)
// Copies every object in the private "receipts" bucket to a local folder (then
// sync that folder to off-site storage), writing a manifest with SHA-256 hashes.
// Incremental: files already present with the same size are skipped.
//
// Usage: npx tsx --env-file=.env.local scripts/backup-documents.ts --out ./backups/documents
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { arg, serviceClient } from "./lib";

async function listAll(db: ReturnType<typeof serviceClient>, prefix: string): Promise<Array<{ name: string; size: number }>> {
  const out: Array<{ name: string; size: number }> = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.storage.from("receipts").list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw error;
    if (!data?.length) break;
    for (const item of data) {
      const full = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null) out.push(...(await listAll(db, full))); // folder
      else out.push({ name: full, size: Number((item.metadata as { size?: number } | null)?.size ?? 0) });
    }
    if (data.length < 1000) break;
  }
  return out;
}

async function main() {
  const outDir = arg("out") ?? "./backups/documents";
  const db = serviceClient();
  const objects = await listAll(db, "");
  const manifest: Array<{ path: string; size: number; sha256: string }> = [];
  let copied = 0;
  for (const o of objects) {
    const dest = path.join(outDir, o.name);
    if (existsSync(dest) && statSync(dest).size === o.size) continue;
    const { data, error } = await db.storage.from("receipts").download(o.name);
    if (error || !data) throw new Error(`Download failed for ${o.name}: ${error?.message}`);
    const bytes = Buffer.from(await data.arrayBuffer());
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, bytes);
    manifest.push({ path: o.name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    copied += 1;
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, `manifest-${new Date().toISOString().replace(/[:.]/g, "")}.json`), JSON.stringify(manifest, null, 2));
  console.log(`Objects: ${objects.length}, newly copied: ${copied}, output: ${outDir}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
