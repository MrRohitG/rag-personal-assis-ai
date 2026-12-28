import fs from "node:fs";
import path from "node:path";
import express from "express";
import multer from "multer";
import { createServer as createViteServer } from "vite";
import { formatGeminiError } from "./server/gemini.ts";
import {
  askQuestion,
  indexUploadedFile,
  type ChatTurn,
} from "./server/ragPipeline.ts";
import {
  deleteDocument,
  listDocuments,
  searchDocuments,
  startBackgroundVectorization,
  vectorizeMissingChunks,
  type SearchMode,
} from "./server/vectorStore.ts";

const PORT = 3000;
const HOST = "0.0.0.0";
const isProduction = process.env.NODE_ENV === "production";

const app = express();
app.use(express.json({ limit: "2mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB
  },
});

function parseSearchMode(raw: unknown): SearchMode {
  if (raw === "bm25" || raw === "vector" || raw === "hybrid") return raw;
  return "hybrid";
}

// Pre-seed sample.txt if present (BM25 only on boot so startup uses 0 API calls)
async function seedSampleDocument(): Promise<void> {
  const samplePath = path.resolve(process.cwd(), "sample.txt");
  if (!fs.existsSync(samplePath)) return;
  try {
    const buffer = fs.readFileSync(samplePath);
    await indexUploadedFile(buffer, "sample.txt", false);
  } catch (err) {
    console.warn("Could not seed sample.txt:", err);
  }
}

app.get("/api/documents", (_req, res) => {
  res.json({ documents: listDocuments() });
});

app.post("/api/documents/upload", upload.single("file"), async (req, res) => {
  if (!req.file) {
    res
      .status(400)
      .json({ error: "No file uploaded. Please select a .pdf or .txt file." });
    return;
  }

  try {
    const result = await indexUploadedFile(
      req.file.buffer,
      req.file.originalname,
      true
    );
    res.json({
      indexed: result,
      documents: listDocuments(),
    });
  } catch (error) {
    const { status, message } = formatGeminiError(error);
    res.status(status).json({ error: message });
  }
});

app.post("/api/documents/vectorize", (req, res) => {
  const source =
    typeof req.body?.source === "string" && req.body.source.trim()
      ? req.body.source.trim()
      : undefined;

  if (source) {
    startBackgroundVectorization(source);
  } else {
    void vectorizeMissingChunks();
  }

  res.json({
    started: true,
    documents: listDocuments(),
  });
});

app.delete("/api/documents/:source", (req, res) => {
  const source = decodeURIComponent(req.params.source);
  const deletedChunks = deleteDocument(source);
  if (deletedChunks === 0) {
    res.status(404).json({ error: `Document "${source}" not found.` });
    return;
  }
  res.json({ deletedChunks, documents: listDocuments() });
});

app.post("/api/search", async (req, res) => {
  const query =
    typeof req.body?.query === "string" ? req.body.query.trim() : "";
  const k =
    typeof req.body?.k === "number"
      ? Math.min(Math.max(req.body.k, 1), 10)
      : 4;
  const mode = parseSearchMode(req.body?.mode);

  if (!query) {
    res.status(400).json({ error: "Search query is required." });
    return;
  }

  try {
    const { results, effectiveMode, notice } = await searchDocuments(
      query,
      k,
      mode
    );
    res.json({
      results: results.map((doc) => ({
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
      effectiveMode,
      notice,
    });
  } catch (error) {
    const { status, message } = formatGeminiError(error);
    res.status(status).json({ error: message });
  }
});

app.post("/api/chat", async (req, res) => {
  const question =
    typeof req.body?.question === "string" ? req.body.question.trim() : "";
  const useRag = req.body?.useRag !== false;
  const searchMode = parseSearchMode(req.body?.searchMode);
  const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
  const history: ChatTurn[] = rawHistory
    .filter(
      (item: unknown): item is ChatTurn =>
        typeof item === "object" &&
        item !== null &&
        ((item as ChatTurn).role === "user" ||
          (item as ChatTurn).role === "assistant") &&
        typeof (item as ChatTurn).content === "string"
    )
    .slice(-12);

  if (!question) {
    res.status(400).json({ error: "Question is required." });
    return;
  }

  try {
    const result = await askQuestion(question, history, useRag, searchMode);
    res.json(result);
  } catch (error) {
    const { status, message } = formatGeminiError(error);
    res.status(status).json({ error: message });
  }
});

app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (!req.path.startsWith("/api/")) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? "File is too large. Please upload a PDF or TXT file under 15 MB."
          : err.message;
      res.status(400).json({ error: message });
      return;
    }
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
);

async function startServer(): Promise<void> {
  await seedSampleDocument();

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.method === "GET" && !req.path.startsWith("/api/")) {
        res.sendFile(path.join(distDir, "index.html"));
        return;
      }
      next();
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(
      `Personal AI Knowledge Assistant listening on http://${HOST}:${PORT}`
    );
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
