# Multimodal RAG Personal Knowledge Assistant

A full-stack Personal Knowledge Assistant built with React, TypeScript, Express, and Gemini API that uses Retrieval Augmented Generation (RAG) to answer questions from uploaded PDF and TXT documents.

## Features

- PDF text extraction (page-by-page via `unpdf`)
- TXT extraction (UTF-8 / Latin-1 fallback)
- Recursive character text chunking (`chunkSize: 500`, `chunkOverlap: 100`)
- **Hybrid Search** combining **BM25** (exact keyword matching) and **Vector Search** (`gemini-embedding-2` cosine similarity) via **Reciprocal Rank Fusion (RRF)**
- Selectable retrieval mode (`Hybrid`, `BM25`, or `Vector`) with per-chunk match badges and graceful rate-limit fallback
- Context-aware question answering using `gemini-3.5-flash-lite` (server-side, free-tier friendly)
- Direct chat mode toggle and conversation history
- Document source and page references with expandable retrieved chunks

## Architecture

Document → Extraction → Chunking → BM25 + Vector Index → Hybrid Search (RRF Fusion) → Top Relevant Chunks → Gemini LLM → Web Chat UI

## Running Locally

1. Install dependencies:

   ```bash
   npm install
   ```

2. Set `GEMINI_API_KEY` in your environment (see `.env.example`).

3. Start the dev server (port 3000):

   ```bash
   npm run dev
   ```

4. Build for production:

   ```bash
   npm run build
   npm start
   ```




<img width="341" height="274" alt="image" src="https://github.com/user-attachments/assets/65716f36-5fa6-4963-9739-d6e49e6a414e" />

## Author

Rohit Gupta
