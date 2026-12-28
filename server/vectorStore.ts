export interface DocumentChunk {
  id: string;
  pageContent: string;
  metadata: {
    source: string;
    fileType: "pdf" | "txt";
    page: number | null;
    chunk: number;
  };
  tokens: string[];
  termFreqs: Map<string, number>;
}

export interface SearchResult {
  id: string;
  pageContent: string;
  metadata: DocumentChunk["metadata"];
  score: number;
}

export interface IndexedDocumentSummary {
  source: string;
  fileType: "pdf" | "txt";
  chunkCount: number;
  pageCount: number | null;
  indexedAt: string;
}

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from",
  "has", "have", "he", "in", "is", "it", "its", "of", "on", "or", "that",
  "the", "to", "was", "were", "will", "with", "this", "what", "when", "where",
  "which", "who", "how", "why", "can", "could", "should", "would", "do", "does",
  "did", "about", "into", "your", "my", "me", "i", "we", "you", "they", "them",
]);

const chunksById = new Map<string, DocumentChunk>();
const indexedAtBySource = new Map<string, string>();

function tokenize(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  const filtered = raw.filter((t) => !STOPWORDS.has(t));
  // Fall back to raw tokens if query contained only stopwords
  return filtered.length > 0 ? filtered : raw;
}

function buildTermFreqs(tokens: string[]): Map<string, number> {
  const freqs = new Map<string, number>();
  for (const token of tokens) {
    freqs.set(token, (freqs.get(token) ?? 0) + 1);
  }
  return freqs;
}

/**
 * Local in-memory BM25 store with stable deduplicating IDs.
 * Uses zero external API calls so large PDF/TXT uploads never hit embedding rate limits.
 */
export async function addDocuments(
  docs: Array<{
    id: string;
    pageContent: string;
    metadata: DocumentChunk["metadata"];
  }>
): Promise<number> {
  if (docs.length === 0) return 0;

  const now = new Date().toISOString();
  for (const doc of docs) {
    const tokens = tokenize(doc.pageContent);
    chunksById.set(doc.id, {
      id: doc.id,
      pageContent: doc.pageContent,
      metadata: doc.metadata,
      tokens,
      termFreqs: buildTermFreqs(tokens),
    });
    indexedAtBySource.set(doc.metadata.source, now);
  }

  return docs.length;
}

export async function searchDocuments(
  query: string,
  k = 4
): Promise<SearchResult[]> {
  if (chunksById.size === 0) return [];

  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const chunks = Array.from(chunksById.values());
  const N = chunks.length;
  const avgDocLen =
    chunks.reduce((sum, c) => sum + c.tokens.length, 0) / Math.max(N, 1);

  const k1 = 1.5;
  const b = 0.75;

  // Document frequency for each unique query term
  const uniqueQueryTerms = Array.from(new Set(queryTokens));
  const docFreq = new Map<string, number>();
  for (const term of uniqueQueryTerms) {
    let df = 0;
    for (const chunk of chunks) {
      if (chunk.termFreqs.has(term)) df += 1;
    }
    docFreq.set(term, df);
  }

  const normalizedPhrase = query.trim().toLowerCase();
  const scored: Array<{ chunk: DocumentChunk; rawScore: number }> = [];

  for (const chunk of chunks) {
    let score = 0;
    const docLen = chunk.tokens.length;

    for (const term of uniqueQueryTerms) {
      const tf = chunk.termFreqs.get(term) ?? 0;
      if (tf === 0) continue;

      const df = docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const denom = tf + k1 * (1 - b + (b * docLen) / Math.max(avgDocLen, 1));
      score += idf * ((tf * (k1 + 1)) / denom);
    }

    // Small boost for exact phrase match
    if (
      normalizedPhrase.length > 3 &&
      chunk.pageContent.toLowerCase().includes(normalizedPhrase)
    ) {
      score += 1.0;
    }

    if (score > 0) {
      scored.push({ chunk, rawScore: score });
    }
  }

  scored.sort((a, b) => b.rawScore - a.rawScore);

  const top = scored.slice(0, k);
  const maxScore = top[0]?.rawScore ?? 1;

  return top.map(({ chunk, rawScore }) => ({
    id: chunk.id,
    pageContent: chunk.pageContent,
    metadata: chunk.metadata,
    score: maxScore > 0 ? rawScore / maxScore : 0,
  }));
}

export function listDocuments(): IndexedDocumentSummary[] {
  const map = new Map<
    string,
    {
      source: string;
      fileType: "pdf" | "txt";
      chunkCount: number;
      pages: Set<number>;
    }
  >();

  for (const chunk of chunksById.values()) {
    const src = chunk.metadata.source;
    let entry = map.get(src);
    if (!entry) {
      entry = {
        source: src,
        fileType: chunk.metadata.fileType,
        chunkCount: 0,
        pages: new Set<number>(),
      };
      map.set(src, entry);
    }
    entry.chunkCount += 1;
    if (chunk.metadata.page !== null) {
      entry.pages.add(chunk.metadata.page);
    }
  }

  return Array.from(map.values())
    .map((e) => ({
      source: e.source,
      fileType: e.fileType,
      chunkCount: e.chunkCount,
      pageCount: e.fileType === "pdf" ? e.pages.size : null,
      indexedAt: indexedAtBySource.get(e.source) ?? new Date().toISOString(),
    }))
    .sort((a, b) => b.indexedAt.localeCompare(a.indexedAt));
}

export function deleteDocument(source: string): number {
  let deleted = 0;
  for (const [id, chunk] of chunksById.entries()) {
    if (chunk.metadata.source === source) {
      chunksById.delete(id);
      deleted += 1;
    }
  }
  indexedAtBySource.delete(source);
  return deleted;
}

export function hasDocuments(): boolean {
  return chunksById.size > 0;
}
