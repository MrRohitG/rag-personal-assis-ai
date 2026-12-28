import { embedQuery, embedTextsSequentially } from "./embeddings.ts";
import { formatGeminiError } from "./gemini.ts";

export type SearchMode = "hybrid" | "bm25" | "vector";
export type MatchType = "bm25" | "vector" | "hybrid";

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
  embedding: number[] | null;
}

export interface SearchResult {
  id: string;
  pageContent: string;
  metadata: DocumentChunk["metadata"];
  score: number;
  matchType: MatchType;
  bm25Rank: number | null;
  vectorRank: number | null;
  vectorScore: number | null;
}

export interface SearchResponse {
  results: SearchResult[];
  effectiveMode: SearchMode;
  notice: string | null;
}

export interface IndexedDocumentSummary {
  source: string;
  fileType: "pdf" | "txt";
  chunkCount: number;
  vectorizedCount: number;
  vectorizing: boolean;
  vectorWarning: string | null;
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

const RRF_K = 60;

const chunksById = new Map<string, DocumentChunk>();
const indexedAtBySource = new Map<string, string>();
const activeVectorJobs = new Set<string>();
const vectorWarningBySource = new Map<string, string>();

function tokenize(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  const filtered = raw.filter((t) => !STOPWORDS.has(t));
  return filtered.length > 0 ? filtered : raw;
}

function buildTermFreqs(tokens: string[]): Map<string, number> {
  const freqs = new Map<string, number>();
  for (const token of tokens) {
    freqs.set(token, (freqs.get(token) ?? 0) + 1);
  }
  return freqs;
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Always stores chunks immediately for BM25 (0 API calls).
 * Vector embeddings are added politely via vectorizeMissingChunks().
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
    const existing = chunksById.get(doc.id);
    chunksById.set(doc.id, {
      id: doc.id,
      pageContent: doc.pageContent,
      metadata: doc.metadata,
      tokens,
      termFreqs: buildTermFreqs(tokens),
      // Keep existing embedding if same chunk text was re-indexed
      embedding:
        existing && existing.pageContent === doc.pageContent
          ? existing.embedding
          : null,
    });
    indexedAtBySource.set(doc.metadata.source, now);
  }

  return docs.length;
}

export async function vectorizeMissingChunks(
  source?: string
): Promise<{
  newlyVectorized: number;
  remaining: number;
  warning: string | null;
}> {
  const missing: DocumentChunk[] = [];
  for (const chunk of chunksById.values()) {
    if (chunk.embedding) continue;
    if (source && chunk.metadata.source !== source) continue;
    missing.push(chunk);
  }

  if (missing.length === 0) {
    if (source) vectorWarningBySource.delete(source);
    return { newlyVectorized: 0, remaining: 0, warning: null };
  }

  const jobKey = source ?? "__all__";
  if (activeVectorJobs.has(jobKey)) {
    return { newlyVectorized: 0, remaining: missing.length, warning: null };
  }

  activeVectorJobs.add(jobKey);
  if (source) vectorWarningBySource.delete(source);

  try {
    const { embeddedCount, failedError } = await embedTextsSequentially(
      missing.map((c) => c.pageContent),
      250,
      (index, vector) => {
        const target = missing[index];
        // Guard against document deletion while background job is running
        if (chunksById.has(target.id)) {
          target.embedding = vector;
        }
      }
    );

    const remaining = missing.length - embeddedCount;
    let warning: string | null = null;
    if (failedError) {
      const formatted = formatGeminiError(new Error(failedError));
      warning = `Vector indexing paused (${embeddedCount}/${missing.length} new vectors saved): ${formatted.message}`;
      if (source) {
        vectorWarningBySource.set(source, warning);
      }
    } else if (source) {
      vectorWarningBySource.delete(source);
    }

    return { newlyVectorized: embeddedCount, remaining, warning };
  } finally {
    activeVectorJobs.delete(jobKey);
  }
}

export function startBackgroundVectorization(source: string): boolean {
  if (activeVectorJobs.has(source)) return false;
  const hasMissing = Array.from(chunksById.values()).some(
    (c) => c.metadata.source === source && c.embedding === null
  );
  if (!hasMissing) return false;

  void vectorizeMissingChunks(source).catch((err) => {
    const formatted = formatGeminiError(err);
    vectorWarningBySource.set(source, formatted.message);
  });
  return true;
}

function runBm25Search(
  query: string,
  limit: number
): Array<{ chunk: DocumentChunk; rawScore: number; rank: number }> {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const chunks = Array.from(chunksById.values());
  const N = chunks.length;
  const avgDocLen =
    chunks.reduce((sum, c) => sum + c.tokens.length, 0) / Math.max(N, 1);

  const k1 = 1.5;
  const b = 0.75;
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
  return scored.slice(0, limit).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

async function runVectorSearch(
  query: string,
  limit: number
): Promise<Array<{ chunk: DocumentChunk; vectorScore: number; rank: number }>> {
  const vectorizedChunks = Array.from(chunksById.values()).filter(
    (c) => c.embedding !== null
  );
  if (vectorizedChunks.length === 0) return [];

  const queryVector = await embedQuery(query);
  const scored = vectorizedChunks.map((chunk) => ({
    chunk,
    vectorScore: cosineSimilarity(queryVector, chunk.embedding!),
  }));

  scored.sort((a, b) => b.vectorScore - a.vectorScore);
  return scored.slice(0, limit).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

/**
 * Supports BM25 (sparse keyword), Vector (dense semantic via gemini-embedding-2),
 * and Hybrid search combining both using Reciprocal Rank Fusion (RRF).
 */
export async function searchDocuments(
  query: string,
  k = 4,
  mode: SearchMode = "hybrid"
): Promise<SearchResponse> {
  if (chunksById.size === 0) {
    return { results: [], effectiveMode: mode, notice: null };
  }

  const candidateLimit = Math.max(k * 3, 12);
  const hasAnyVectors = Array.from(chunksById.values()).some(
    (c) => c.embedding !== null
  );

  // Pure BM25 mode
  if (mode === "bm25") {
    const bm25Hits = runBm25Search(query, k);
    const maxRaw = bm25Hits[0]?.rawScore ?? 1;
    return {
      results: bm25Hits.map((hit) => ({
        id: hit.chunk.id,
        pageContent: hit.chunk.pageContent,
        metadata: hit.chunk.metadata,
        score: maxRaw > 0 ? hit.rawScore / maxRaw : 0,
        matchType: "bm25",
        bm25Rank: hit.rank,
        vectorRank: null,
        vectorScore: null,
      })),
      effectiveMode: "bm25",
      notice: null,
    };
  }

  // Pure Vector mode
  if (mode === "vector") {
    if (!hasAnyVectors) {
      return {
        results: [],
        effectiveMode: "vector",
        notice:
          'No vector embeddings are generated yet. Click "Vectorize" on a document in the sidebar (or switch to BM25 / Hybrid mode).',
      };
    }

    const vectorHits = await runVectorSearch(query, k);
    return {
      results: vectorHits.map((hit) => ({
        id: hit.chunk.id,
        pageContent: hit.chunk.pageContent,
        metadata: hit.chunk.metadata,
        score: Math.max(0, Math.min(1, hit.vectorScore)),
        matchType: "vector",
        bm25Rank: null,
        vectorRank: hit.rank,
        vectorScore: hit.vectorScore,
      })),
      effectiveMode: "vector",
      notice: null,
    };
  }

  // Hybrid mode: BM25 + Vector Search fused with Reciprocal Rank Fusion (RRF)
  const bm25Hits = runBm25Search(query, candidateLimit);
  let vectorHits: Array<{
    chunk: DocumentChunk;
    vectorScore: number;
    rank: number;
  }> = [];
  let notice: string | null = null;
  let effectiveMode: SearchMode = "hybrid";

  if (!hasAnyVectors) {
    effectiveMode = "bm25";
    notice =
      'Vector embeddings are not generated yet for your documents—showing BM25 keyword results. Click "Vectorize" in the sidebar to enable full Hybrid Search.';
  } else {
    try {
      vectorHits = await runVectorSearch(query, candidateLimit);
    } catch (error) {
      effectiveMode = "bm25";
      const formatted = formatGeminiError(error);
      notice = `Vector search unavailable (${formatted.message})—showing BM25 keyword results instead.`;
    }
  }

  if (effectiveMode === "bm25") {
    const topBm25 = bm25Hits.slice(0, k);
    const maxRaw = topBm25[0]?.rawScore ?? 1;
    return {
      results: topBm25.map((hit) => ({
        id: hit.chunk.id,
        pageContent: hit.chunk.pageContent,
        metadata: hit.chunk.metadata,
        score: maxRaw > 0 ? hit.rawScore / maxRaw : 0,
        matchType: "bm25",
        bm25Rank: hit.rank,
        vectorRank: null,
        vectorScore: null,
      })),
      effectiveMode,
      notice,
    };
  }

  // Fuse BM25 + Vector rankings via Reciprocal Rank Fusion (RRF)
  const fused = new Map<
    string,
    {
      chunk: DocumentChunk;
      rrfScore: number;
      bm25Rank: number | null;
      vectorRank: number | null;
      vectorScore: number | null;
    }
  >();

  for (const hit of bm25Hits) {
    const entry = fused.get(hit.chunk.id) ?? {
      chunk: hit.chunk,
      rrfScore: 0,
      bm25Rank: null,
      vectorRank: null,
      vectorScore: null,
    };
    entry.bm25Rank = hit.rank;
    entry.rrfScore += 1 / (RRF_K + hit.rank);
    fused.set(hit.chunk.id, entry);
  }

  for (const hit of vectorHits) {
    const entry = fused.get(hit.chunk.id) ?? {
      chunk: hit.chunk,
      rrfScore: 0,
      bm25Rank: null,
      vectorRank: null,
      vectorScore: null,
    };
    entry.vectorRank = hit.rank;
    entry.vectorScore = hit.vectorScore;
    entry.rrfScore += 1 / (RRF_K + hit.rank);
    fused.set(hit.chunk.id, entry);
  }

  const ranked = Array.from(fused.values()).sort(
    (a, b) => b.rrfScore - a.rrfScore
  );
  const top = ranked.slice(0, k);
  const maxRrf = top[0]?.rrfScore ?? 1;

  return {
    results: top.map((item) => ({
      id: item.chunk.id,
      pageContent: item.chunk.pageContent,
      metadata: item.chunk.metadata,
      score: maxRrf > 0 ? item.rrfScore / maxRrf : 0,
      matchType:
        item.bm25Rank !== null && item.vectorRank !== null
          ? "hybrid"
          : item.bm25Rank !== null
          ? "bm25"
          : "vector",
      bm25Rank: item.bm25Rank,
      vectorRank: item.vectorRank,
      vectorScore: item.vectorScore,
    })),
    effectiveMode: "hybrid",
    notice,
  };
}

export function listDocuments(): IndexedDocumentSummary[] {
  const map = new Map<
    string,
    {
      source: string;
      fileType: "pdf" | "txt";
      chunkCount: number;
      vectorizedCount: number;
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
        vectorizedCount: 0,
        pages: new Set<number>(),
      };
      map.set(src, entry);
    }
    entry.chunkCount += 1;
    if (chunk.embedding !== null) {
      entry.vectorizedCount += 1;
    }
    if (chunk.metadata.page !== null) {
      entry.pages.add(chunk.metadata.page);
    }
  }

  return Array.from(map.values())
    .map((e) => ({
      source: e.source,
      fileType: e.fileType,
      chunkCount: e.chunkCount,
      vectorizedCount: e.vectorizedCount,
      vectorizing: activeVectorJobs.has(e.source) || activeVectorJobs.has("__all__"),
      vectorWarning: vectorWarningBySource.get(e.source) ?? null,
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
  vectorWarningBySource.delete(source);
  return deleted;
}

export function hasDocuments(): boolean {
  return chunksById.size > 0;
}
