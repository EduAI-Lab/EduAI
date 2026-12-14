const FIGURE_DATA_URL_PREFIX = /^data:(image\/(?:png|jpeg|gif|webp));base64,/;

/** Decodes a stored figure data URL, or null when it isn't one we serve. */
export function parseFigureDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = FIGURE_DATA_URL_PREFIX.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], bytes: Buffer.from(dataUrl.slice(match[0].length), "base64") };
}

export function isFigureDataUrl(value) {
  return typeof value === "string" && FIGURE_DATA_URL_PREFIX.test(value);
}
