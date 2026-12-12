import { describe, expect, it, vi } from "vitest";
import {
  QUESTION_UPLOAD_MAX_FILE_BYTES,
  QUESTION_UPLOAD_MAX_TEXT_CHARS,
  noTextDetectedMessage,
  validateQuestionUploadFile,
  validateQuestionUploadText,
} from "@/utils/questionUploadLimits";

describe("Question Maker upload resource guards", () => {
  it("rejects an oversized file before any reader/OCR work can start", () => {
    const file = new File(["x"], "exam.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "size", { value: QUESTION_UPLOAD_MAX_FILE_BYTES + 1 });

    expect(validateQuestionUploadFile(file)).toMatch(/too large/i);
  });

  it("allows a normal-sized file", () => {
    const file = new File(["x"], "exam.pdf", { type: "application/pdf" });
    expect(validateQuestionUploadFile(file)).toBeNull();
  });

  it("rejects extracted text over the server upload budget", () => {
    const upload = vi.fn();
    const text = "x".repeat(QUESTION_UPLOAD_MAX_TEXT_CHARS + 1);
    const error = validateQuestionUploadText(text);
    if (!error) upload(text);

    expect(error).toMatch(/extracted text|maximum/i);
    expect(upload).not.toHaveBeenCalled();
  });

  it("allows normal extracted text", () => {
    expect(validateQuestionUploadText("Question 1: explain the algorithm.")).toBeNull();
  });
});

describe("no-text upload messages", () => {
  it("explains that a PDF may be scanned or printed to PDF, and what to upload instead", () => {
    expect(noTextDetectedMessage("pdf")).toBe(
      'No text detected in the uploaded file. This PDF may be a scan, or saved with "Print to PDF", which can turn text into pictures. Upload the original PDF, or upload the pages as images.',
    );
  });

  it("suggests a clearer image when OCR finds no text", () => {
    expect(noTextDetectedMessage("image")).toBe(
      "No text detected in the uploaded file. Try a clearer or higher-resolution image.",
    );
  });

  it("keeps the plain no-text message for a text file", () => {
    expect(noTextDetectedMessage("text")).toBe("No text detected in the uploaded file.");
  });
});
