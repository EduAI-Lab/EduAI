const COURSE_RAG_KEYWORDS = [
  "course",
  "material",
  "materials",
  "document",
  "chapter",
  "lecture",
  "assignment",
  "syllabus",
  "reading",
  "textbook",
  "slide",
  "slides",
  "module",
  "week ",
  "summarize",
  "summary",
  "what did",
  "what does",
  "according to",
  "from the",
  "in class",
  "professor",
  "instructor",
  "exam",
  "midterm",
  "final",
  "quiz",
  "lab",
  "tutorial",
  "content",
  "about the",
];

const GREETING_PATTERN =
  /^(hi|hello|hey|good morning|good afternoon|good evening|thanks|thank you|ok|okay|bye)\b/i;

const GENERIC_KNOWLEDGE_PATTERN = /^what\s+is\b/i;
// Misspelled "what is" (#2243); generic only if no word is a near-miss of a course keyword.
const MISSPELLED_GENERIC_PATTERN = /^(?:waht|wat|whta|wht|wut)\s+is\b/i;

const FUZZY_KEYWORDS = COURSE_RAG_KEYWORDS.filter((kw) => /^[a-z]{5,}$/.test(kw));

// Optimal string alignment distance (Levenshtein plus adjacent transpositions).
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

// Short words are skipped and the first letter must match, to avoid false positives.
function hasNearCourseKeyword(lower: string): boolean {
  const words = lower.match(/[a-z]+/g) ?? [];
  return words.some(
    (word) =>
      word.length >= 4 &&
      FUZZY_KEYWORDS.some(
        (kw) =>
          kw[0] === word[0] &&
          Math.abs(kw.length - word.length) <= 2 &&
          editDistance(word, kw) <= (kw.length >= 8 ? 2 : 1),
      ),
  );
}

const CODE_REQUEST_PATTERN =
  /\b(write|implement|create|debug|fix)\b.*\b(code|function|program|script|algorithm)\b|\b(python|javascript|typescript|java|c\+\+)\b.*\b(code|function|implement)\b/i;

/**
 * Returns true when a turn should use course-material RAG (auto-inject or tool path).
 * Borderline cases escalate to true when a course is selected (correctness over speed).
 */
export function needsCourseRag(message: string, hasCourse: boolean): boolean {
  if (!hasCourse) return false;

  const trimmed = message.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();

  if (GREETING_PATTERN.test(trimmed)) {
    return false;
  }

  if (CODE_REQUEST_PATTERN.test(lower)) {
    return false;
  }

  const hasCourseKeyword = COURSE_RAG_KEYWORDS.some((kw) => lower.includes(kw));

  if (GENERIC_KNOWLEDGE_PATTERN.test(lower) && !hasCourseKeyword) {
    return false;
  }

  if (MISSPELLED_GENERIC_PATTERN.test(lower) && !hasCourseKeyword && !hasNearCourseKeyword(lower)) {
    return false;
  }

  if (hasCourseKeyword) {
    return true;
  }

  // Substantive question with course context — escalate for correctness.
  if (trimmed.includes("?") && trimmed.length >= 12) {
    return true;
  }

  return false;
}
