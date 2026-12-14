/**
 * Browser-side upload budgets mirrored by the Question Maker backend's QM_*
 * settings. The server remains authoritative; these guards avoid reading a
 * file into memory or starting OCR when the request is guaranteed to fail.
 */
export const QUESTION_UPLOAD_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const QUESTION_UPLOAD_MAX_TEXT_CHARS = 120_000;

const formatMiB = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

/** Returns an accessible user-facing error, or null when the file is allowed. */
export function validateQuestionUploadFile(file: File): string | null {
  if (file.size > QUESTION_UPLOAD_MAX_FILE_BYTES) {
    return `This file is too large. Choose a file smaller than ${formatMiB(QUESTION_UPLOAD_MAX_FILE_BYTES)}.`;
  }
  return null;
}

/** Returns an accessible user-facing error, or null when text is allowed. */
export function validateQuestionUploadText(text: string): string | null {
  if (text.length > QUESTION_UPLOAD_MAX_TEXT_CHARS) {
    return `The extracted text is too long. Choose a smaller file (maximum ${QUESTION_UPLOAD_MAX_TEXT_CHARS.toLocaleString()} characters).`;
  }
  return null;
}

/**
 * Explains an upload with no readable text. PDFs are read from their text layer
 * only, so a scan or a "Print to PDF" copy that turned text into drawings has none.
 */
export function noTextDetectedMessage(kind: "pdf" | "image" | "text"): string {
  if (kind === "pdf") {
    return 'No text detected in the uploaded file. This PDF may be a scan, or saved with "Print to PDF", which can turn text into pictures. Upload the original PDF, or upload the pages as images.';
  }
  if (kind === "image") {
    return "No text detected in the uploaded file. Try a clearer or higher-resolution image.";
  }
  return "No text detected in the uploaded file.";
}
