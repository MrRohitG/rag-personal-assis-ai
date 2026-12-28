# Multimodal RAG Personal Knowledge Assistant

A full-stack Personal Knowledge Assistant built with React, TypeScript, Express, and Gemini API that uses Retrieval Augmented Generation (RAG) to answer questions from uploaded PDF and TXT documents.

## Features

- PDF text extraction (page-by-page via `unpdf`)
- TXT extraction (UTF-8 / Latin-1 fallback)
- Recursive character text chunking (`chunkSize: 500`, `chunkOverlap: 100`)
- Local in-memory BM25 retrieval (zero API calls needed for uploading or searching)
- Context-aware question answering using `gemini-3.5-flash-lite` (server-side, free-tier friendly)
- Direct chat mode toggle and conversation history
- Document source and page references with expandable retrieved chunks

## Architecture

Document → Extraction → Chunking → Local BM25 Index → Retrieval → Gemini Answer → Web Chat UI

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

## Author

Rohit Gupta