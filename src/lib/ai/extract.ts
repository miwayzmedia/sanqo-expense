// Language: TypeScript
// Server-side AI document extraction. The API key never leaves the server.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import sharp from "sharp";
import { serverEnv } from "@/lib/server-env";
import { RAW_JSON_SCHEMA, rawExtractionSchema, type RawExtraction } from "@/lib/ai/extraction-schema";
import { extractionPrompt } from "@/lib/ai/prompt";

export class ExtractionUnsupportedError extends Error {}
export class ExtractionNotConfiguredError extends Error {}

export interface ExtractorInput {
  bytes: Buffer;
  mimeType: string;
  categoryNames: string[];
  country: string | null;
}

export interface ExtractorOutput {
  provider: string;
  model: string;
  raw: RawExtraction;
}

export interface DocumentExtractor {
  extract(input: ExtractorInput): Promise<ExtractorOutput>;
}

const MAX_IMAGE_EDGE = 2000; // px — keeps receipts readable while limiting tokens
const MAX_PDF_BYTES = 30 * 1024 * 1024;

/** Prepare an image for the model (original file is never modified). */
async function toModelImage(bytes: Buffer, mimeType: string): Promise<{ data: string; media_type: "image/jpeg" | "image/png" }> {
  try {
    const img = sharp(bytes, { failOn: "error" }).rotate(); // honour EXIF orientation
    const out = await img
      .resize({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    return { data: out.toString("base64"), media_type: "image/jpeg" };
  } catch {
    if (mimeType === "image/heic" || mimeType === "image/heif") {
      throw new ExtractionUnsupportedError(
        "This HEIC photo could not be read automatically on the server. Please enter the details manually — the photo is still attached as evidence.",
      );
    }
    throw new ExtractionUnsupportedError("The image could not be read. Please enter the details manually.");
  }
}

export class AnthropicExtractor implements DocumentExtractor {
  private client: Anthropic;
  constructor(private apiKey: string, private model: string, timeoutMs: number, baseURL?: string) {
    // baseURL is only overridden by the test stack's local double (ANTHROPIC_BASE_URL).
    this.client = new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 2, ...(baseURL ? { baseURL } : {}) });
  }

  async extract({ bytes, mimeType, categoryNames, country }: ExtractorInput): Promise<ExtractorOutput> {
    const content: Anthropic.ContentBlockParam[] = [];
    if (mimeType === "application/pdf") {
      if (bytes.length > MAX_PDF_BYTES) throw new ExtractionUnsupportedError("This PDF is too large for automatic reading.");
      content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: bytes.toString("base64") } });
    } else {
      const img = await toModelImage(bytes, mimeType);
      content.push({ type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } });
    }
    content.push({ type: "text", text: "Extract the fields from this document." });

    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 4096,
      system: extractionPrompt(categoryNames, country),
      messages: [{ role: "user", content }],
      output_config: { format: { type: "json_schema", schema: RAW_JSON_SCHEMA as unknown as Record<string, unknown> } },
    });

    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error("The AI service returned an unreadable response.");
    }
    const parsed = rawExtractionSchema.safeParse(json);
    if (!parsed.success) throw new Error("The AI response did not match the expected format.");
    return { provider: "anthropic", model: response.model ?? this.model, raw: parsed.data };
  }
}

export function getExtractor(): DocumentExtractor {
  const env = serverEnv();
  if (env.AI_PROVIDER === "anthropic") {
    if (!env.ANTHROPIC_API_KEY) {
      throw new ExtractionNotConfiguredError("AI extraction is not configured (ANTHROPIC_API_KEY is missing).");
    }
    return new AnthropicExtractor(env.ANTHROPIC_API_KEY, env.AI_MODEL, env.AI_TIMEOUT_MS, env.ANTHROPIC_BASE_URL);
  }
  throw new ExtractionNotConfiguredError(`Unknown AI provider ${String(env.AI_PROVIDER)}`);
}
