// Detects question text that points at a figure, table, or slide the student may not see (#2295).

const VISUAL_NOUN = "(?:figure|diagram|table|image|picture|chart|graph|illustration|screenshot)";

// "Figure 2.1", "Fig. 3", "Table 4", "Listing 2-1", "Slide 12".
const NUMBERED_REFERENCE =
  /\b(?:fig(?:ure)?s?\.?|tables?|diagrams?|listings?|exhibits?|slides?)\s*#?\d+(?:[.-]\d+)*[a-z]?\b/i;

// "the diagram above", "the chart shown", "see the figure", "on the previous slide".
const POSITIONAL_REFERENCES: readonly RegExp[] = [
  new RegExp(`\\b${VISUAL_NOUN}s?\\s+(?:above|shown|provided)\\b`, "i"),
  new RegExp(`\\b(?:above|accompanying|attached|preceding)\\s+${VISUAL_NOUN}s?\\b`, "i"),
  /\b(?:see|in|from|refer to)\s+the\s+(?:figure|diagram|image|picture|illustration|screenshot)\b/i,
  /\b(?:on|in|from)\s+the\s+(?:previous|next|following|lecture|last)\s+slides?\b/i,
];

// "below"/"following" are fine when the table or ASCII diagram is written inline.
const FORWARD_REFERENCES: readonly RegExp[] = [
  new RegExp(`\\b${VISUAL_NOUN}s?\\s+below\\b`, "i"),
  new RegExp(`\\b(?:following|below)\\s+${VISUAL_NOUN}s?\\b`, "i"),
];

const INLINE_VISUAL = /```|^\s*\|.*\|\s*$/m;

/** Returns the first phrase that refers to an unseen figure/table/slide, or null. */
export function findFigureReference(text: string | null | undefined): string | null {
  if (!text) return null;
  const patterns = INLINE_VISUAL.test(text)
    ? [NUMBERED_REFERENCE, ...POSITIONAL_REFERENCES]
    : [NUMBERED_REFERENCE, ...POSITIONAL_REFERENCES, ...FORWARD_REFERENCES];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match[0];
  }
  return null;
}

export const FIGURE_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

export const MAX_FIGURE_IMAGE_BYTES = 2 * 1024 * 1024;
