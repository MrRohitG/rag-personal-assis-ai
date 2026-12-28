export interface IndexedDocument {
  source: string;
  fileType: "pdf" | "txt";
  chunkCount: number;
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
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: SourceReference[];
  retrievedDocuments?: RetrievedChunk[];
  mode?: "rag" | "chat";
  isError?: boolean;
}
