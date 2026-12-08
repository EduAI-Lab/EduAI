// Detects question text that points at a figure, table, or slide the student may not see (#2295).

const VISUAL_NOUN = "(?:figure|diagram|table|image|picture|chart|graph|illustration|screenshot)";
const NUMBER = "\\s*#?\\d+(?:[.-]\\d+)*[a-z]?\\b";
// "A hash table 8 slots wide" is a size, not a reference.
const NOT_A_SIZE =
  "(?!\\s+(?:slots?|buckets?|entries|rows?|columns?|cells?|bits?|bytes?|elements?|items?|keys?|wide|long|deep|high)\\b)";

// Unambiguous: numbered references, "the diagram above", "on the previous slide".
const STRONG_REFERENCES: readonly RegExp[] = [
  new RegExp(`\\bfig(?:ure)?s?\\.?${NUMBER}`, "i"),
  // Capitalised "Table 4" / "Listing 2-1" / "Slide 12"; lowercase only after a pointing verb.
  new RegExp(`\\b(?:Tables?|Diagrams?|Listings?|Exhibits?|Slides?)${NUMBER}${NOT_A_SIZE}`),
  new RegExp(
    `\\b(?:see|in|from|on|using|per)\\s+(?:the\\s+)?(?:tables?|diagrams?|listings?|exhibits?|slides?)${NUMBER}${NOT_A_SIZE}`,
    "i",
  ),
  new RegExp(`\\b${VISUAL_NOUN}s?\\s+above\\b`, "i"),
  new RegExp(`\\b(?:above|preceding)\\s+${VISUAL_NOUN}s?\\b`, "i"),
  /\b(?:on|in|from)\s+the\s+(?:previous|next|following|lecture|last)\s+slides?\b/i,
];

// Usually a reference, but ordinary CS wording can hit these too.
const WEAK_REFERENCES: readonly RegExp[] = [
  new RegExp(`\\b${VISUAL_NOUN}s?\\s+(?:shown|provided)\\b`, "i"),
  new RegExp(`\\b(?:accompanying|attached)\\s+${VISUAL_NOUN}s?\\b`, "i"),
  /\b(?:see|refer to)\s+the\s+(?:figure|diagram|image|picture|illustration|screenshot)\b/i,
  // "in the image?" but not "in the image header" or "in the image after a blur".
  /\b(?:in|from)\s+the\s+(?:figure|diagram|image|picture|illustration|screenshot)(?=\s*(?:[,.;?!]|$))/i,
];

// "below"/"following" are fine when the table, diagram, or edge list is written inline.
const FORWARD_REFERENCES: readonly RegExp[] = [
  new RegExp(`\\b${VISUAL_NOUN}s?\\s+below\\b`, "i"),
  new RegExp(`\\b(?:following|below)\\s+${VISUAL_NOUN}s?\\b`, "i"),
];

const INLINE_VISUAL = /```|^\s*\|.*\|\s*$/m;
// "the following graph: A-B (4), ..." puts the content right after a colon.
const COLON_THEN_CONTENT = /^[^.?!\n]*:\s*\S/;

export type FigureReference = {
  phrase: string;
  /** False for wording that also appears in self-contained questions; review rather than reject. */
  strong: boolean;
};

/** The first phrase that refers to an unseen figure/table/slide, strong matches first, or null. */
export function matchFigureReference(text: string | null | undefined): FigureReference | null {
  if (!text) return null;
  for (const pattern of STRONG_REFERENCES) {
    const match = pattern.exec(text);
    if (match) return { phrase: match[0], strong: true };
  }
  for (const pattern of WEAK_REFERENCES) {
    const match = pattern.exec(text);
    if (match) return { phrase: match[0], strong: false };
  }
  if (INLINE_VISUAL.test(text)) return null;
  for (const pattern of FORWARD_REFERENCES) {
    const match = pattern.exec(text);
    if (match && !COLON_THEN_CONTENT.test(text.slice(match.index + match[0].length))) {
      return { phrase: match[0], strong: false };
    }
  }
  return null;
}

/** Returns the first phrase that refers to an unseen figure/table/slide, or null. */
export function findFigureReference(text: string | null | undefined): string | null {
  return matchFigureReference(text)?.phrase ?? null;
}

export const FIGURE_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

export const MAX_FIGURE_IMAGE_BYTES = 2 * 1024 * 1024;
