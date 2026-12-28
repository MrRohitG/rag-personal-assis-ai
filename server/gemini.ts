import { GoogleGenAI } from "@google/genai";

let cachedClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Please check your API key in Settings > Secrets."
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedClient;
}

export function formatGeminiError(error: unknown): {
  status: number;
  message: string;
} {
  const rawMessage =
    error instanceof Error ? error.message : String(error ?? "Unknown error");

  if (rawMessage.includes("GEMINI_API_KEY is not configured")) {
    return { status: 500, message: rawMessage };
  }
  if (
    rawMessage.includes("API_KEY_INVALID") ||
    rawMessage.includes("PERMISSION_DENIED") ||
    rawMessage.includes("403")
  ) {
    return {
      status: 403,
      message:
        "Gemini API authentication failed. Please check your API key in Settings > Secrets.",
    };
  }
  if (rawMessage.includes("RESOURCE_EXHAUSTED") || rawMessage.includes("429")) {
    return {
      status: 429,
      message:
        "Gemini API quota exceeded. Please try again shortly or select a billing-enabled API key in Settings > Secrets.",
    };
  }
  if (
    rawMessage.includes("Unsupported file type") ||
    rawMessage.includes("No readable text found") ||
    rawMessage.includes("Expected a .txt file")
  ) {
    return { status: 400, message: rawMessage };
  }
  if (rawMessage.includes("NOT_FOUND") || rawMessage.includes("404")) {
    return {
      status: 404,
      message: `Requested Gemini model was not found: ${rawMessage}`,
    };
  }
  return {
    status: 500,
    message: rawMessage || "Failed to communicate with Gemini API.",
  };
}
