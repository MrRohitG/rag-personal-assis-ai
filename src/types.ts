export type SearchMode = "hybrid" | "bm25" | "vector";
export type MatchType = "bm25" | "vector" | "hybrid";

export interface IndexedDocument {
  source: string;
  fileType: "pdf" | "txt";
  chunkCount: number;
  vectorizedCount: number;
  vectorizing: boolean;
  vectorWarning: string | null;
  pageCount: number | null;
  indexedAt: string;
}

export interface SourceReference {
  document: string;
  page: number | null;
}

export interface RetrievedChunk {
  id: string;
  content: string;
  source: string;
  page: number | null;
  chunk: number;
  score: number;
  matchType: MatchType;
  bm25Rank: number | null;
  vectorRank: number | null;
  vectorScore: number | null;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: SourceReference[];
  retrievedDocuments?: RetrievedChunk[];
  mode?: "rag" | "chat";
  searchMode?: SearchMode;
  notice?: string | null;
  isError?: boolean;
}
