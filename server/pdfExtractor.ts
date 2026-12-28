import { extractText } from "unpdf";

export interface ExtractedPage {
  source: string;
  fileType: "pdf" | "txt";
  page: number | null;
  content: string;
}

/**
 * Port of pdf_extractor.py using pure-JS unpdf (no native canvas/python required).
 */
export async function extractPdfText(
  buffer: Buffer,
  fileName: string
): Promise<ExtractedPage[]> {
  const uint8 = new Uint8Array(buffer);
  const { text } = await extractText(uint8, { mergePages: false });
  const pages = Array.isArray(text) ? text : [text];

  return pages.map((pageContent, index) => ({
    source: fileName,
    fileType: "pdf",
    page: index + 1,
    content: (pageContent ?? "").trim(),
  }));
}
