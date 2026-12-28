import { getGeminiClient } from "./gemini.ts";

function normalizeVector(values: number[]): number[] {
  let sumSq = 0;
  for (const v of values) {
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return values;
  return values.map((v) => v / norm);
}

function isRateLimitError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Compute a single normalized embedding vector using gemini-embedding-2.
 * Retries once on transient 429 rate-limit errors.
 */
export async function embedSingleText(text: string): Promise<number[]> {
  const ai = getGeminiClient();
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await ai.models.embedContent({
        model: "gemini-embedding-2",
        contents: text,
      });

      const values = result.embeddings?.[0]?.values ?? [];
      if (values.length === 0) {
        throw new Error("Received an empty embedding vector from Gemini API.");
      }
      return normalizeVector(values);
    } catch (error) {
      if (attempt < maxAttempts && isRateLimitError(error)) {
        await sleep(2500);
        continue;
      }
      throw error;
    }
  }

  throw new Error("Failed to compute embedding vector.");
}

export async function embedQuery(text: string): Promise<number[]> {
  return embedSingleText(text);
}

export interface PartialEmbeddingResult {
  vectors: Array<number[] | null>;
  embeddedCount: number;
  failedError: string | null;
}

/**
 * Sequentially embeds texts with gentle pacing so free-tier RPM limits aren't overwhelmed.
 * Returns partial progress if a rate limit or API error stops embedding mid-way.
 */
export async function embedTextsSequentially(
  texts: string[],
  delayMs = 250,
  onProgress?: (index: number, vector: number[]) => void
): Promise<PartialEmbeddingResult> {
  const vectors: Array<number[] | null> = texts.map(() => null);
  let embeddedCount = 0;

  for (let i = 0; i < texts.length; i++) {
    try {
      const vec = await embedSingleText(texts[i]);
      vectors[i] = vec;
      embeddedCount += 1;
      onProgress?.(i, vec);
      if (i < texts.length - 1 && delayMs > 0) {
        await sleep(delayMs);
      }
    } catch (error) {
      const rawMessage =
        error instanceof Error ? error.message : String(error ?? "Unknown error");
      return {
        vectors,
        embeddedCount,
        failedError: rawMessage,
      };
    }
  }

  return { vectors, embeddedCount, failedError: null };
}
