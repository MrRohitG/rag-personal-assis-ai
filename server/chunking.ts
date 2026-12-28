import type { ExtractedPage } from "./pdfExtractor.ts";

export interface TextChunk {
  source: string;
  fileType: "pdf" | "txt";
  page: number | null;
  content: string;
}

const DEFAULT_CHUNK_SIZE = 500;
const DEFAULT_CHUNK_OVERLAP = 100;
const DEFAULT_SEPARATORS = ["\n\n", "\n", " ", ""];

function mergeSplits(
  splits: string[],
  separator: string,
  chunkSize: number,
  chunkOverlap: number
): string[] {
  const docs: string[] = [];
  let current: string[] = [];
  let total = 0;
  const sepLen = separator.length;

  for (const piece of splits) {
    if (!piece) continue;
    const pieceLen = piece.length;

    if (total + pieceLen + (current.length > 0 ? sepLen : 0) > chunkSize) {
      if (current.length > 0) {
        const joined = current.join(separator).trim();
        if (joined) docs.push(joined);

        while (
          current.length > 0 &&
          (total > chunkOverlap ||
            (total + pieceLen + sepLen > chunkSize && total > 0))
        ) {
          const removed = current.shift()!;
          total -= removed.length + (current.length > 0 ? sepLen : 0);
        }
      }
    }

    current.push(piece);
    total += pieceLen + (current.length > 1 ? sepLen : 0);
  }

  if (current.length > 0) {
    const joined = current.join(separator).trim();
    if (joined) docs.push(joined);
  }

  return docs;
}

function recursiveSplit(
  text: string,
  separators: string[],
  chunkSize: number,
  chunkOverlap: number
): string[] {
  if (text.length <= chunkSize) {
    const trimmed = text.trim();
    return trimmed ? [trimmed] : [];
  }

  let separator = separators[separators.length - 1] ?? "";
  let nextSeparators: string[] = [];

  for (let i = 0; i < separators.length; i++) {
    const sep = separators[i];
    if (sep === "") {
      separator = sep;
      nextSeparators = [];
      break;
    }
    if (text.includes(sep)) {
      separator = sep;
      nextSeparators = separators.slice(i + 1);
      break;
    }
  }

  const rawSplits = separator === "" ? Array.from(text) : text.split(separator);
  const finalChunks: string[] = [];
  let goodSplits: string[] = [];

  for (const s of rawSplits) {
    if (s.length < chunkSize) {
      goodSplits.push(s);
    } else {
      if (goodSplits.length > 0) {
        finalChunks.push(
          ...mergeSplits(goodSplits, separator, chunkSize, chunkOverlap)
        );
        goodSplits = [];
      }
      if (nextSeparators.length === 0) {
        finalChunks.push(s.trim());
      } else {
        finalChunks.push(
          ...recursiveSplit(s, nextSeparators, chunkSize, chunkOverlap)
        );
      }
    }
  }

  if (goodSplits.length > 0) {
    finalChunks.push(
      ...mergeSplits(goodSplits, separator, chunkSize, chunkOverlap)
    );
  }

  return finalChunks.filter((c) => c.length > 0);
}

/**
 * Port of chunking.py (RecursiveCharacterTextSplitter: chunk_size=500, chunk_overlap=100).
 */
export function splitDocuments(
  extractedData: ExtractedPage[],
  chunkSize = DEFAULT_CHUNK_SIZE,
  chunkOverlap = DEFAULT_CHUNK_OVERLAP
): TextChunk[] {
  const allChunks: TextChunk[] = [];

  for (const pageData of extractedData) {
    if (!pageData.content.trim()) continue;
    const chunks = recursiveSplit(
      pageData.content,
      DEFAULT_SEPARATORS,
      chunkSize,
      chunkOverlap
    );
    for (const chunk of chunks) {
      allChunks.push({
        source: pageData.source,
        fileType: pageData.fileType,
        page: pageData.page,
        content: chunk,
      });
    }
  }

  return allChunks;
}
