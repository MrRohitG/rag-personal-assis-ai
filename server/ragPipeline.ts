import path from "node:path";
import { getGeminiClient } from "./gemini.ts";
import { extractPdfText } from "./pdfExtractor.ts";
import { extractTxtText } from "./textExtractor.ts";
import { splitDocuments } from "./chunking.ts";
import {
  addDocuments,
  hasDocuments,
  searchDocuments,
  startBackgroundVectorization,
  type MatchType,
  type SearchMode,
} from "./vectorStore.ts";

const FREE_TIER_MODEL = "gemini-3.5-flash-lite";

export interface SourceReference {
  document: string;
  page: number | null;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface RetrievedDocumentItem {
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

export interface AskQuestionResult {
  answer: string;
  sources: SourceReference[];
  retrievedDocuments: RetrievedDocumentItem[];
  mode: "rag" | "chat";
  searchMode: SearchMode;
  notice: string | null;
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED");
}

async function callModelWithRetry(
  prompt: string,
  systemInstruction: string
): Promise<string> {
  const ai = getGeminiClient();
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const interaction = await ai.interactions.create({
        model: FREE_TIER_MODEL,
        input: prompt,
        system_instruction: systemInstruction,
        store: false,
      });
      return interaction.output_text?.trim() || "";
    } catch (error) {
      if (attempt < maxAttempts && isRateLimitError(error)) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      throw error;
    }
  }
  return "";
}

/**
 * Indexes a PDF/TXT file immediately into BM25, then politely computes
 * gemini-embedding-2 vectors sequentially so Hybrid Search works automatically.
 * If the free-tier rate limit pauses vectorization, the file remains searchable via BM25.
 */
export async function indexUploadedFile(
  buffer: Buffer,
  fileName: string,
  computeVectors = true
): Promise<{
  fileName: string;
  fileType: "pdf" | "txt";
  chunkCount: number;
  vectorizing: boolean;
  pageCount: number | null;
}> {
  const safeName = path.basename(fileName);
  const ext = path.extname(safeName).toLowerCase();

  let extracted;
  let fileType: "pdf" | "txt";

  if (ext === ".pdf") {
    extracted = await extractPdfText(buffer, safeName);
    fileType = "pdf";
  } else if (ext === ".txt") {
    extracted = extractTxtText(buffer, safeName);
    fileType = "txt";
  } else {
    throw new Error(
      `Unsupported file type "${ext || "unknown"}". Please upload a .pdf or .txt file.`
    );
  }

  const chunks = splitDocuments(extracted);
  const docs = chunks
    .map((chunk, index) => ({
      id: `${safeName}_page_${chunk.page ?? "na"}_chunk_${index}`,
      pageContent: chunk.content,
      metadata: {
        source: safeName,
        fileType: chunk.fileType,
        page: chunk.page,
        chunk: index,
      },
    }))
    .filter((doc) => doc.pageContent.trim().length > 0);

  if (docs.length === 0) {
    throw new Error(`No readable text found in "${safeName}".`);
  }

  await addDocuments(docs);

  // Start vectorization asynchronously so large PDFs never time out the HTTP upload
  const vectorizing = computeVectors
    ? startBackgroundVectorization(safeName)
    : false;

  return {
    fileName: safeName,
    fileType,
    chunkCount: docs.length,
    vectorizing,
    pageCount: fileType === "pdf" ? extracted.length : null,
  };
}

function formatHistory(history: ChatTurn[]): string {
  if (!history.length) return "None";
  return history
    .slice(-10)
    .map(
      (turn) => `${turn.role === "user" ? "User" : "Assistant"}: ${turn.content}`
    )
    .join("\n");
}

/**
 * Complete Hybrid RAG pipeline: BM25 + Vector Search (RRF) -> gemini-3.5-flash-lite.
 */
export async function askQuestion(
  question: string,
  history: ChatTurn[] = [],
  useRag = true,
  searchMode: SearchMode = "hybrid"
): Promise<AskQuestionResult> {
  const chatHistoryText = formatHistory(history);

  if (useRag && hasDocuments()) {
    const {
      results: documents,
      effectiveMode,
      notice,
    } = await searchDocuments(question, 4, searchMode);

    if (documents.length === 0) {
      return {
        answer:
          notice ||
          "I could not find relevant information in your uploaded documents for that question. Try rephrasing or switching to Hybrid/Vector search.",
        sources: [],
        retrievedDocuments: [],
        mode: "rag",
        searchMode: effectiveMode,
        notice,
      };
    }

    const context = documents
      .map((doc) => {
        const source = doc.metadata.source || "Unknown";
        const page = doc.metadata.page ?? "N/A";
        return `Document: ${source}\nPage: ${page}\nContent:\n${doc.pageContent}\n\n--------------------`;
      })
      .join("\n");

    const prompt = `Conversation History:
${chatHistoryText}

Retrieved Context:
${context}

User Question:
${question}

Answer:`;

    const text = await callModelWithRetry(
      prompt,
      `You are a helpful Personal Knowledge Assistant.

Answer the user's question using ONLY the provided context.

Instructions:
1. Give clear and accurate answers.
2. Explain in simple language.
3. Use examples when useful.
4. Do not invent information.
5. If the answer is not available in the context, clearly say that the uploaded documents do not contain enough information.
6. Use conversation history to understand follow-up questions, but use the document context as the factual source.`
    );

    const sources: SourceReference[] = [];
    for (const doc of documents) {
      const sourceInfo: SourceReference = {
        document: doc.metadata.source || "Unknown",
        page: doc.metadata.page,
      };
      if (
        !sources.some(
          (s) => s.document === sourceInfo.document && s.page === sourceInfo.page
        )
      ) {
        sources.push(sourceInfo);
      }
    }

    return {
      answer:
        text || "I could not generate a response from the retrieved context.",
      sources,
      retrievedDocuments: documents.map((doc) => ({
        id: doc.id,
        content: doc.pageContent,
        source: doc.metadata.source,
        page: doc.metadata.page,
        chunk: doc.metadata.chunk,
        score: doc.score,
        matchType: doc.matchType,
        bm25Rank: doc.bm25Rank,
        vectorRank: doc.vectorRank,
        vectorScore: doc.vectorScore,
      })),
      mode: "rag",
      searchMode: effectiveMode,
      notice,
    };
  }

  // Direct chat fallback (matching app.py)
  const prompt =
    history.length > 0
      ? `Conversation History:\n${chatHistoryText}\n\nUser Question:\n${question}`
      : question;

  const text = await callModelWithRetry(
    prompt,
    "You are a helpful Personal AI Knowledge Assistant. Give clear, accurate, concise answers in simple language."
  );

  return {
    answer: text || "I could not generate a response.",
    sources: [],
    retrievedDocuments: [],
    mode: "chat",
    searchMode,
    notice: null,
  };
}
