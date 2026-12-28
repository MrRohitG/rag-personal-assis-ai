import path from "node:path";
import type { ExtractedPage } from "./pdfExtractor.ts";

/**
 * Port of text_extractor.py supporting UTF-8 (with BOM) and Latin-1 fallback.
 */
export function extractTxtText(
  buffer: Buffer,
  fileName: string
): ExtractedPage[] {
  const ext = path.extname(fileName).toLowerCase();
  if (ext !== ".txt") {
    throw new Error(`Expected a .txt file, got: ${ext || "unknown"}`);
  }

  let content: string;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    content = decoder.decode(buffer).replace(/^\uFEFF/, "").trim();
  } catch {
    const fallbackDecoder = new TextDecoder("iso-8859-1");
    content = fallbackDecoder.decode(buffer).trim();
  }

  if (!content) {
    return [];
  }

  return [
    {
      source: fileName,
      fileType: "txt",
      page: null,
      content,
    },
  ];
}
