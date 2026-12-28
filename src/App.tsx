import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  Bot,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Menu,
  Search,
  Send,
  Sparkles,
  Trash2,
  Upload,
  User,
  X,
} from "lucide-react";
import type {
  ChatMessage,
  IndexedDocument,
  MatchType,
  RetrievedChunk,
  SearchMode,
} from "./types";

const MATCH_BADGE_STYLES: Record<MatchType, string> = {
  hybrid: "border-emerald-200 bg-emerald-50 text-emerald-800",
  bm25: "border-amber-200 bg-amber-50 text-amber-800",
  vector: "border-sky-200 bg-sky-50 text-sky-800",
};

const MATCH_BADGE_LABEL: Record<MatchType, string> = {
  hybrid: "Hybrid (BM25 + Vector)",
  bm25: "BM25 Keyword",
  vector: "Vector Meaning",
};

const SEARCH_MODE_OPTIONS: Array<{
  value: SearchMode;
  label: string;
  hint: string;
}> = [
  {
    value: "hybrid",
    label: "Hybrid",
    hint: "Combines BM25 keywords + Vector meaning (RRF).",
  },
  {
    value: "bm25",
    label: "BM25",
    hint: "Exact keyword matching only (0 embedding calls).",
  },
  {
    value: "vector",
    label: "Vector",
    hint: "Meaning-based similarity search only.",
  },
];

function MessageSources({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(false);
  const sources = message.sources ?? [];
  const chunks = message.retrievedDocuments ?? [];

  if (sources.length === 0 && chunks.length === 0 && !message.notice) {
    return null;
  }

  return (
    <div className="mt-3 border-t border-slate-200 pt-2.5">
      {message.notice && (
        <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
          {message.notice}
        </p>
      )}

      {(sources.length > 0 || chunks.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span className="font-medium text-slate-700">Sources:</span>
          {sources.map((src, idx) => (
            <span
              key={`${src.document}-${src.page ?? "na"}-${idx}`}
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-700"
            >
              <FileText className="h-3 w-3 text-slate-500" />
              {src.document}
              {src.page !== null ? ` (Page ${src.page})` : ""}
            </span>
          ))}
          {chunks.length > 0 && (
            <button
              type="button"
              onClick={() => setOpen((prev) => !prev)}
              className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              {open ? (
                <>
                  Hide retrieved chunks <ChevronUp className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  View retrieved chunks ({chunks.length}){" "}
                  <ChevronDown className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          )}
        </div>
      )}

      {open && chunks.length > 0 && (
        <div className="mt-2.5 space-y-2">
          {chunks.map((chunk) => (
            <div
              key={chunk.id}
              className="rounded-md border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-700"
            >
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 font-medium text-slate-600">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>
                    {chunk.source}
                    {chunk.page !== null ? ` · Page ${chunk.page}` : ""} · Chunk{" "}
                    {chunk.chunk + 1}
                  </span>
                  <span
                    className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                      MATCH_BADGE_STYLES[chunk.matchType]
                    }`}
                  >
                    {MATCH_BADGE_LABEL[chunk.matchType]}
                  </span>
                </div>
                <span className="tabular-nums text-slate-500">
                  Score: {(chunk.score * 100).toFixed(0)}%
                  {chunk.bm25Rank !== null ? ` · BM25 #${chunk.bm25Rank}` : ""}
                  {chunk.vectorScore !== null
                    ? ` · Cos ${(chunk.vectorScore * 100).toFixed(0)}%`
                    : ""}
                </span>
              </div>
              <p className="whitespace-pre-wrap leading-relaxed text-slate-800">
                {chunk.content}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);

  const [documents, setDocuments] = useState<IndexedDocument[]>([]);
  const [useRag, setUseRag] = useState(true);
  const [searchMode, setSearchMode] = useState<SearchMode>("hybrid");
  const [uploading, setUploading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [docNotice, setDocNotice] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<RetrievedChunk[] | null>(
    null
  );

  const [sidebarOpen, setSidebarOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const hasActiveVectorizing = documents.some((d) => d.vectorizing);

  useEffect(() => {
    void fetchDocuments();
  }, []);

  useEffect(() => {
    if (!hasActiveVectorizing) return;
    const timer = window.setInterval(() => {
      void fetchDocuments();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasActiveVectorizing]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  async function readJsonSafe(res: Response): Promise<Record<string, any>> {
    const text = await res.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return {
        error: `Server returned an unexpected response (HTTP ${res.status}).`,
      };
    }
  }

  async function fetchDocuments() {
    try {
      const res = await fetch("/api/documents");
      const data = await readJsonSafe(res);
      if (res.ok && Array.isArray(data.documents)) {
        setDocuments(data.documents);
      }
    } catch {
      setDocError("Could not load indexed documents.");
    }
  }

  async function handleFileUpload(file: File | null) {
    if (!file) return;
    setDocError(null);
    setDocNotice(null);
    setUploading(true);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("/api/documents/upload", {
        method: "POST",
        body: formData,
      });
      const data = await readJsonSafe(res);

      if (!res.ok) {
        setDocError(data.error || `Failed to index document (HTTP ${res.status}).`);
        return;
      }

      if (Array.isArray(data.documents)) {
        setDocuments(data.documents);
      }
      if (data.indexed) {
        setDocNotice(
          `Uploaded ${data.indexed.fileName} (${data.indexed.chunkCount} chunks). Ready for search now${
            data.indexed.vectorizing ? "; generating vectors in background..." : "."
          }`
        );
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : "";
      setDocError(
        detail
          ? `Upload failed: ${detail}`
          : "Network error while uploading document."
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function handleVectorizeDocument(source: string) {
    setDocError(null);
    setDocNotice(null);

    try {
      const res = await fetch("/api/documents/vectorize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source }),
      });
      const data = await readJsonSafe(res);

      if (!res.ok) {
        setDocError(data.error || "Failed to start vectorization.");
        return;
      }

      if (Array.isArray(data.documents)) {
        setDocuments(data.documents);
      }
    } catch {
      setDocError("Could not start vectorization.");
    }
  }

  async function handleDeleteDocument(source: string) {
    setDocError(null);
    setDocNotice(null);

    try {
      const res = await fetch(`/api/documents/${encodeURIComponent(source)}`, {
        method: "DELETE",
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        setDocError(data.error || "Failed to remove document.");
        return;
      }
      if (Array.isArray(data.documents)) {
        setDocuments(data.documents);
      }
    } catch {
      setDocError("Network error while removing document.");
    }
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const query = searchQuery.trim();
    if (!query || searching) return;

    setDocError(null);
    setSearchNotice(null);
    setSearching(true);
    try {
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, k: 3, mode: searchMode }),
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        setDocError(data.error || "Search failed.");
        return;
      }
      setSearchResults(Array.isArray(data.results) ? data.results : []);
      setSearchNotice(data.notice ?? null);
    } catch {
      setDocError("Network error while searching documents.");
    } finally {
      setSearching(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const question = input.trim();
    if (!question || loading) return;

    const userMsg: ChatMessage = {
      id: `${Date.now()}-user`,
      role: "user",
      content: question,
    };

    const historyPayload = messages
      .filter((m) => !m.isError)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question,
          history: historyPayload,
          useRag,
          searchMode,
        }),
      });
      const data = await readJsonSafe(res);

      if (!res.ok) {
        setMessages((prev) => [
          ...prev,
          {
            id: `${Date.now()}-error`,
            role: "assistant",
            content: data.error || "Failed to generate an answer.",
            isError: true,
          },
        ]);
        return;
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-assistant`,
          role: "assistant",
          content: data.answer || "",
          sources: data.sources ?? [],
          retrievedDocuments: data.retrievedDocuments ?? [],
          mode: data.mode,
          searchMode: data.searchMode,
          notice: data.notice ?? null,
        },
      ]);
      void fetchDocuments();
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-error`,
          role: "assistant",
          content: "Could not reach the server. Please try again.",
          isError: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  const totalChunks = documents.reduce((acc, doc) => acc + doc.chunkCount, 0);
  const activeModeMeta =
    SEARCH_MODE_OPTIONS.find((opt) => opt.value === searchMode) ??
    SEARCH_MODE_OPTIONS[0];

  return (
    <div className="flex h-dvh overflow-hidden bg-white text-slate-900">
      {/* Mobile sidebar backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-20 bg-slate-900/30 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar (Knowledge Base & Hybrid Search Panel) */}
      <aside
        className={`fixed inset-y-0 left-0 z-30 flex w-80 shrink-0 flex-col border-r border-slate-200 bg-slate-50 transition-transform duration-150 lg:static lg:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            Knowledge Base
          </h2>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-800 lg:hidden"
            aria-label="Close sidebar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          {/* Document upload */}
          <div>
            <p className="mb-2 text-xs font-medium text-slate-700">
              Upload Document (.pdf or .txt)
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,application/pdf,text/plain"
              className="hidden"
              onChange={(e) =>
                void handleFileUpload(e.target.files?.[0] ?? null)
              }
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-dashed border-slate-300 bg-white px-3 py-3 text-sm font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 disabled:opacity-60"
            >
              {uploading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Indexing...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" />
                  Choose PDF or TXT file
                </>
              )}
            </button>

            {docNotice && (
              <p className="mt-2 rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs text-emerald-800">
                {docNotice}
              </p>
            )}
            {docError && (
              <p className="mt-2 rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-700">
                {docError}
              </p>
            )}
          </div>

          {/* RAG mode toggle */}
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-slate-200 bg-white p-3">
            <input
              type="checkbox"
              checked={useRag}
              onChange={(e) => setUseRag(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-500"
            />
            <span className="text-xs leading-relaxed text-slate-700">
              <span className="block font-semibold text-slate-900">
                Use uploaded documents (RAG)
              </span>
              Retrieve relevant chunks and cite document sources.
            </span>
          </label>

          {/* Search mode selector */}
          <div>
            <p className="mb-2 text-xs font-medium text-slate-700">
              Retrieval Mode
            </p>
            <div className="grid grid-cols-3 gap-1 rounded-md border border-slate-200 bg-white p-1">
              {SEARCH_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSearchMode(opt.value)}
                  className={`rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                    searchMode === opt.value
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500">
              {activeModeMeta.hint}
            </p>
          </div>

          {/* Indexed documents list */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-medium text-slate-700">
                Indexed Documents ({documents.length})
              </p>
              <span className="text-xs tabular-nums text-slate-500">
                {totalChunks} chunks
              </span>
            </div>

            {documents.length === 0 ? (
              <p className="rounded-md border border-slate-200 bg-white p-3 text-xs text-slate-500">
                No documents indexed yet. Upload a PDF or TXT file to query your
                notes.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {documents.map((doc) => {
                  const needsVectors = doc.vectorizedCount < doc.chunkCount;
                  const isVectorizing = doc.vectorizing;
                  return (
                    <li
                      key={doc.source}
                      className="rounded-md border border-slate-200 bg-white px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <FileText className="h-4 w-4 shrink-0 text-slate-500" />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-slate-900">
                              {doc.source}
                            </p>
                            <p className="text-[11px] tabular-nums text-slate-500">
                              {doc.fileType.toUpperCase()}
                              {doc.pageCount !== null
                                ? ` · ${doc.pageCount} pg`
                                : ""}{" "}
                              · {doc.chunkCount} chunks · {doc.vectorizedCount}/
                              {doc.chunkCount} vec
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDocument(doc.source)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                          aria-label={`Remove ${doc.source}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {doc.vectorWarning && (
                        <p className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] leading-snug text-amber-800">
                          {doc.vectorWarning}
                        </p>
                      )}

                      {needsVectors && (
                        <button
                          type="button"
                          disabled={isVectorizing}
                          onClick={() =>
                            void handleVectorizeDocument(doc.source)
                          }
                          className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                        >
                          {isVectorizing ? (
                            <>
                              <Loader2 className="h-3 w-3 animate-spin" />
                              Generating vectors ({doc.vectorizedCount}/
                              {doc.chunkCount})...
                            </>
                          ) : (
                            <>
                              <Sparkles className="h-3 w-3" />
                              Vectorize remaining (
                              {doc.chunkCount - doc.vectorizedCount})
                            </>
                          )}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Search tester */}
          <div className="border-t border-slate-200 pt-4">
            <p className="mb-2 text-xs font-medium text-slate-700">
              Test Search ({activeModeMeta.label})
            </p>
            <form onSubmit={handleSearch} className="flex gap-1.5">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by keyword or meaning..."
                className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={searching || !searchQuery.trim()}
                className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                aria-label="Search documents"
              >
                {searching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
              </button>
            </form>

            {searchNotice && (
              <p className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800">
                {searchNotice}
              </p>
            )}

            {searchResults && (
              <div className="mt-2.5 space-y-2">
                {searchResults.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No matching chunks found.
                  </p>
                ) : (
                  searchResults.map((chunk) => (
                    <div
                      key={chunk.id}
                      className="rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-700"
                    >
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-1 font-medium text-slate-500">
                        <span className="truncate">
                          {chunk.source}
                          {chunk.page !== null ? ` p.${chunk.page}` : ""}
                        </span>
                        <span
                          className={`rounded border px-1 py-0.5 text-[10px] ${
                            MATCH_BADGE_STYLES[chunk.matchType]
                          }`}
                        >
                          {chunk.matchType.toUpperCase()} ·{" "}
                          {(chunk.score * 100).toFixed(0)}%
                        </span>
                      </div>
                      <p className="line-clamp-4 leading-relaxed">
                        {chunk.content}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-slate-200 p-3">
          <button
            type="button"
            onClick={() => setMessages([])}
            disabled={messages.length === 0}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            Clear chat history
          </button>
        </div>
      </aside>

      {/* Main Chat Area */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="rounded p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
            aria-label="Open knowledge base sidebar"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div>
            <h1 className="text-lg font-semibold leading-tight text-slate-900">
              Personal AI Knowledge Assistant
            </h1>
            <p className="text-xs text-slate-500">
              Ask me anything!
              {useRag && documents.length > 0
                ? ` ${activeModeMeta.label} search across ${
                    documents.length
                  } document${documents.length === 1 ? "" : "s"}.`
                : " Direct chat mode."}
            </p>
          </div>
        </header>

        {/* Chat message list */}
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
            {messages.length === 0 ? (
              <div className="py-12 text-center">
                <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-700">
                  <Bot className="h-6 w-6" />
                </div>
                <p className="text-base font-medium text-slate-900">
                  Personal AI Knowledge Assistant
                </p>
                <p className="mt-1 text-sm text-slate-500">
                  Upload a PDF or TXT file from the sidebar to run Hybrid
                  Search (BM25 keywords + Vector meaning) with source citations.
                </p>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${
                    msg.role === "user" ? "justify-end" : "justify-start"
                  }`}
                >
                  {msg.role === "assistant" && (
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white">
                      <Bot className="h-4 w-4" />
                    </div>
                  )}

                  <div
                    className={`max-w-[85%] rounded-lg px-4 py-3 text-sm leading-relaxed ${
                      msg.role === "user"
                        ? "bg-slate-900 text-white"
                        : msg.isError
                        ? "border border-red-200 bg-red-50 text-red-800"
                        : "border border-slate-200 bg-white text-slate-800"
                    }`}
                  >
                    {msg.role === "assistant" && !msg.isError ? (
                      <div className="space-y-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 [&_li]:my-0.5 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-medium [&_code]:rounded [&_code]:bg-slate-100 [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[13px] [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-slate-900 [&_pre]:p-3 [&_pre]:text-xs [&_pre]:text-slate-100 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_strong]:font-semibold">
                        <ReactMarkdown>{msg.content}</ReactMarkdown>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                    )}

                    {msg.role === "assistant" && !msg.isError && (
                      <MessageSources message={msg} />
                    )}
                  </div>

                  {msg.role === "user" && (
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-200 text-slate-700">
                      <User className="h-4 w-4" />
                    </div>
                  )}
                </div>
              ))
            )}

            {loading && (
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white">
                  <Bot className="h-4 w-4" />
                </div>
                <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-600">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Thinking...
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Bottom input bar */}
        <div className="border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
          <form
            onSubmit={handleSubmit}
            className="mx-auto flex max-w-3xl items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask your question..."
              disabled={loading}
              className="flex-1 rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="inline-flex h-[42px] items-center justify-center gap-1.5 rounded-md bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              aria-label="Send question"
            >
              <Send className="h-4 w-4" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
