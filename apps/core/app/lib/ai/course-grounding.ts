import type { HybridRagHit } from "~/lib/chat-rag";

/**
 * Course-chat grounding checks that run before the model (#1936).
 *
 * A small chat model given excerpts that don't answer the question tends to
 * answer anyway — "When is Lab 15 due?" against materials that only mention
 * Lab 14 came back with an invented date and a cited file name that doesn't
 * exist. A prompt instruction alone doesn't stop that, so when retrieval can't
 * support the question the route replies with a fixed message instead of
 * generating.
 */

/** Fixed reply when the course materials can't answer a course question. */
export const COURSE_MATERIALS_NO_COVERAGE_REPLY =
  "The course materials don't cover this. Check Canvas or ask your instructor.";

/** A numbered course item named in a question, e.g. "Lab 15". */
export type CourseItemRef = { kind: CourseItemKind; number: number };

/**
 * Graded or scheduled items, the ones a student asks due dates and weights
 * about — the shape of the #1936 failure. Content containers (lecture, week,
 * chapter, module) are left out on purpose: their later chunks rarely repeat
 * the number, so a literal check would send covered questions to Canvas.
 *
 * Each kind lists the spellings that name it in a question; matching against
 * excerpts also accepts abbreviations (see `refPatterns`).
 */
const COURSE_ITEMS = [
  { kind: "lab", aliases: ["lab"] },
  { kind: "assignment", aliases: ["assignment", "assgn", "assn", "asgn", "asg"] },
  { kind: "quiz", aliases: ["quiz"] },
  { kind: "homework", aliases: ["homework", "hw"] },
  { kind: "project", aliases: ["project"] },
  { kind: "midterm", aliases: ["midterm"] },
  { kind: "exam", aliases: ["exam"] },
  { kind: "tutorial", aliases: ["tutorial"] },
  { kind: "problem set", aliases: ["problem set", "pset"] },
] as const;

/** A graded item kind the coverage check knows, e.g. "lab". */
export type CourseItemKind = (typeof COURSE_ITEMS)[number]["kind"];

/** Keyed without separators, so "Problem-Set" and "problemset" both resolve. */
const KIND_BY_ALIAS = new Map<string, CourseItemKind>(
  COURSE_ITEMS.flatMap((item) =>
    item.aliases.map((alias) => [alias.replace(/ /g, ""), item.kind] as const),
  ),
);

/** Regex alternation over item words: longest first, escaped, any separator for a space. */
function itemAlternation(words: readonly string[]): string {
  return [...words]
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, String.raw`[\s_-]*`))
    .join("|");
}

const ITEM_WORDS = itemAlternation(COURSE_ITEMS.flatMap((item) => [...item.aliases]));

/** What may sit between an item word and its number: "Lab 15", "labs-15", "Quiz no. 4". */
const BEFORE_ITEM_NUMBER = String.raw`s?[\s_-]*(?:#|no\.?\s*|number\s*)?`;

/**
 * A number right after the item word that is really a weight, time, or score:
 * "exam 40%", "midterm 2pm", "quiz 5 marks". Also rules out "3.2" section
 * numbering.
 */
const NOT_AN_ITEM_NUMBER = String.raw`(?![\d%]|\.\d|\s*(?:%|percent\b|am\b|pm\b|marks?\b|points?\b|pts\b))`;

const COURSE_ITEM_REF_RE = new RegExp(
  String.raw`\b(${ITEM_WORDS})${BEFORE_ITEM_NUMBER}0*(\d{1,3})${NOT_AN_ITEM_NUMBER}`,
  "gi",
);

/** Numbered course items the question names, de-duplicated, in order of first mention. */
export function extractCourseItemRefs(question: string): CourseItemRef[] {
  const refs: CourseItemRef[] = [];
  const seen = new Set<string>();
  for (const match of question.matchAll(COURSE_ITEM_REF_RE)) {
    const kind = KIND_BY_ALIAS.get(match[1].toLowerCase().replace(/[\s_-]+/g, ""));
    if (!kind) continue;
    const number = Number(match[2]);
    const key = `${kind}:${number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ kind, number });
  }
  return refs;
}

/** "chapter" with minPrefix 2 → "ch(?:a(?:p(?:t(?:e(?:r)?)?)?)?)?" — any abbreviation of the word. */
function prefixAlternation(word: string, minPrefix: number): string {
  let tail = "";
  for (let i = word.length - 1; i >= minPrefix; i--) {
    tail = `(?:${word[i]}${tail})?`;
  }
  return word.slice(0, minPrefix) + tail;
}

/**
 * Patterns that count as mentioning the item in an excerpt and in a material
 * title. "lab", 15 → "Lab 15", "lab15", "LAB-15", "Lab 015", never "Lab 150"
 * or "XLab 15". Body text accepts the word, its aliases ("HW3"), any
 * abbreviation of two letters or more ("Asg 2"), and a capital initial glued
 * to the number ("A2", "L14"). File names abbreviate hardest
 * ("ZZ-TEST-DATA301-L14-Data-Cleaning"), so a title may use any initial.
 */
/** What counts as a mention of one item, in excerpt text and in a material title. */
type CourseItemPatterns = { content: RegExp[]; title: RegExp };

function refPatterns(ref: CourseItemRef, titleMinPrefix = 1): CourseItemPatterns {
  const number = String.raw`s?\.?[\s_-]*(?:#|no\.?\s*)?0*${ref.number}(?!\d)`;
  const itemAliases = COURSE_ITEMS.find((item) => item.kind === ref.kind)?.aliases ?? [ref.kind];
  const aliases = itemAlternation(itemAliases);
  const contentWords = [prefixAlternation(ref.kind.replace(/ /g, ""), 2), aliases];
  const titleWords = [prefixAlternation(ref.kind.replace(/ /g, ""), titleMinPrefix), aliases];
  const initial = ref.kind[0].toUpperCase();
  return {
    content: [
      new RegExp(String.raw`(?<![a-z])(?:${contentWords.join("|")})${number}`, "i"),
      new RegExp(String.raw`(?<![A-Za-z])${initial}[-_]?0*${ref.number}(?!\d)`),
    ],
    title: new RegExp(String.raw`(?<![a-z])(?:${titleWords.join("|")})${number}`, "i"),
  };
}

/**
 * True when a material title names the item, e.g. "assignment2" or "A2 - Arrays"
 * for Assignment 2. Stricter than the coverage check, because a match pulls the
 * file in: a lone initial also names other files ("L15_nDArrays" is a lecture,
 * "M2_…" a module), so every kind needs two letters ("La 15", "Mi 2"); only
 * assignments keep the "A2" form (#2278).
 */
export function titleNamesCourseItem(title: string, ref: CourseItemRef): boolean {
  return refPatterns(ref, ref.kind === "assignment" ? 1 : 2).title.test(title);
}

/** A lecture deck the question names: "L1.2", "lecture 10", "slide deck 2" (#2240). */
export type DeckRef = { major: number; minor: number | null };

// A bare "L<n>" needs the ".<minor>" ("L1.2"): "L1 and L2 cache" is not about decks.
const DECK_REF_RE =
  /(?:\b(?:lecture|lec|slide\s*deck|deck)\s*#?\s*0*(\d{1,2})(?:\.(\d{1,2}))?|\bL0*(\d{1,2})\.(\d{1,2}))(?!\d|\.\d)/gi;

/** Lecture decks the question names, de-duplicated. */
export function extractDeckRefs(question: string): DeckRef[] {
  const refs: DeckRef[] = [];
  for (const match of question.matchAll(DECK_REF_RE)) {
    const minor = match[2] ?? match[4];
    const ref = {
      major: Number(match[1] ?? match[3]),
      minor: minor === undefined ? null : Number(minor),
    };
    if (!refs.some((seen) => seen.major === ref.major && seen.minor === ref.minor)) refs.push(ref);
  }
  return refs;
}

/** True when a title starts with a lecture-deck code ("L1.2_…", "Lec 3 …"), like `titleNamesDeck`. */
export function isDeckTitle(title: string): boolean {
  return /^\s*L(?:ec(?:ture)?)?[\s_-]*\d/i.test(title);
}

/**
 * True when a deck title starts with the lecture code: "L1.2_Intro…" for L1.2,
 * and "L2.1_…" or "L2_…" for deck 2.
 * shortcut: needs the "L<n>" title prefix COSC 111 uses; match slide headings if other courses name decks differently.
 */
export function titleNamesDeck(title: string, ref: DeckRef): boolean {
  const minor = ref.minor === null ? "(?:\\.\\d+)?" : `\\.0*${ref.minor}`;
  return new RegExp(`^\\s*L(?:ec(?:ture)?)?[\\s_-]*0*${ref.major}${minor}(?![\\d.])`, "i").test(
    title,
  );
}

/**
 * Course items the question names that no excerpt or material title
 * mentions. Lenient on purpose — titles and abbreviations count — because a
 * wrong "not covered" sends a student away from a real answer.
 */
export function findUncoveredCourseItemRefs(
  question: string,
  excerpts: HybridRagHit[],
): CourseItemRef[] {
  return extractCourseItemRefs(question).filter((ref) => {
    const patterns = refPatterns(ref);
    return !excerpts.some(
      (excerpt) =>
        patterns.content.some((pattern) => pattern.test(excerpt.content)) ||
        patterns.title.test(excerpt.materialTitle),
    );
  });
}

/**
 * "Solve this", "just give me the answer", "do my homework for me" (#1918). The
 * model has to see these to refuse them. "When is the solution posted?" is not one.
 */
const ANSWER_REQUEST_RE =
  /\bsolve\s+(?:this|these|it|that|them|(?:my\s+|the\s+)?(?:question|problem|assignment|homework|hw|lab|quiz|exam|midterm)|q\s?\d)|\b(?:give|tell|send|show|need|want)\s+(?:me\s+)?(?:(?:the|an)\s+)?(?:(?:final|correct|full)\s+)?(?:answers?|solutions?)\b|\bwhat(?:'s|\s+is|\s+are)\s+the\s+(?:(?:final|correct)\s+)?(?:answers?|solutions?)\b|\b(?:answer|do|complete|finish)\s+(?:this|these|it|my\s+\w+)\s+for\s+me\b|\bwhat\s+the\s+(?:(?:final|correct)\s+)?(?:answers?|solutions?)\s+(?:is|are)\b/i;

/** What a copied question carries and a logistics question rarely does: "(5 marks)", or "(a) … (b)". */
const PASTE_MARKER_RE = /[([]\s*\d+\s*(?:marks?|points?|pts)\b[^)\]]*[)\]]|\(a\)(?=[\s\S]*\(b\))/i;

/** The other copied shape: the message opens "Assignment 2, Question 1". */
const PASTE_HEADING_RE = new RegExp(
  String.raw`^\s*(?:${ITEM_WORDS})${BEFORE_ITEM_NUMBER}\d{1,3}\s*[,:.–—-]?\s*(?:question|q)\s*#?\d{1,2}\b`,
  "i",
);

/** Words that turn "give me the answers" into a question about dates or releases. */
const ANSWER_LOGISTICS_RE =
  /\b(?:when|due|deadline|posted|release[ds]?|key|late|penalty|worth|weight(?:ed|ing)?|submit(?:ted|ting)?|submission|extension)\b/i;

/**
 * A question about handing the work in. Needs the question mark, so a pasted
 * problem about due dates ("when a book is due, ...") is not caught.
 */
const LOGISTICS_QUESTION_RE =
  /\b(?:when|where|what|how|is|are|was|will|can|do|does|did)\b[^.?!]*\b(?:due(?!\s+to\b)|deadline|late|penalty|worth|weight(?:ed|ing)?|posted|submit(?:ted|ting)?|submission|extension)\b[^.?!]*\?/i;

/**
 * A pasted assignment or exam question: a marker followed by enough text to be
 * the question itself, so "Is Quiz 3 (10 marks) due Friday?" stays out.
 * shortcut: a pasted question with no marker or under 8 words is still treated
 * as naming an item; widen if students hit it.
 */
function isPastedQuestion(question: string): boolean {
  // The earliest marker starts the paste; "(5 marks)" later in the text is part of it.
  const marker = [PASTE_MARKER_RE.exec(question), PASTE_HEADING_RE.exec(question)]
    .filter((match) => match !== null)
    .sort((a, b) => a.index - b.index)[0];
  if (!marker) return false;
  const body = question.slice(marker.index + marker[0].length);
  if (LOGISTICS_QUESTION_RE.test(body)) return false;
  return (body.match(/[a-z0-9]+/gi)?.length ?? 0) >= 8;
}

/**
 * Strong, mostly-unambiguous CS/programming signals, used only to decide
 * whether a zero-hit question should skip the fixed "materials don't cover
 * this" reply (#2239). Earlier drafts also matched plain English words
 * (class, object, function, variable, sort, loop, tree, graph, git, syntax)
 * that are everyday vocabulary in any subject and fired on ordinary course
 * logistics questions — a real review (42 hand-written cases) found 5/16
 * course-logistics questions and 8/8 non-CS-subject questions wrongly
 * matched. Narrowed to terms that read as CS almost nowhere else. Two-word
 * phrases ("for loop", "hash map") are intentionally kept even though their
 * bare head noun ("loop", "map") was dropped as too generic alone.
 */
const GENERAL_CS_TOPIC_RE =
  /\b(cookies?|https?|api|algorithms?|data\s*structures?|recursions?|recursive|pointers?|hash\s*(?:map|table)s?|big[\s-]?o\b|binary\s*search|linked\s*lists?|compilers?|quicksort|mergesort|heapsort|bubble\s*sort|insertion\s*sort|selection\s*sort|for\s+loops?|while\s+loops?|nested\s+loops?|python|java(?:script)?|c#|html|css|\bsql\b|regex(?:es)?)\b|(?<![\w+])c\+\+(?![\w+])/i;

/**
 * This course's own numbered lecture/week/module content — broader than
 * extractCourseItemRefs, which only tracks graded items and deliberately
 * skips content containers like "lecture" (their later chunks rarely repeat
 * the number). Needed here because "Lecture 5" names this course's own
 * material just as much as "Assignment 3" does.
 */
const COURSE_CONTENT_CONTAINER_RE =
  /\b(?:lecture|week|module|chapter|unit|session|class)\s*#?0*\d{1,3}\b/i;

/**
 * The bare single-letter-plus-number form course materials are often named
 * by on file names and in casual references ("A3", "L5") — not matched by
 * extractCourseItemRefs, which only parses the alias words themselves.
 */
const BARE_INITIAL_ITEM_RE = /\b[A-Za-z][-_]?0*\d{1,2}\b/;

/**
 * Course-context words and phrases with no number attached — "the professor
 * says", "our syllabus", "this course" — that still mean the question is
 * about this course's own content, not general knowledge, even without a
 * numbered item to key off (#2239 review: a real test found these catch most
 * of the course-specific false positives the numbered checks above miss).
 */
const COURSE_CONTEXT_WORDS_RE =
  /\b(assignments?|labs?|lectures?|midterms?|exams?|quizz?es?|finals?|due|deadlines?|professors?|instructors?|syllabus|syllabi|textbooks?)\b|\bthis\s+course\b|\bour\s+class\b|\bwe\s+covered\b|\bin\s+class\b/i;

/**
 * A question that reads as general programming/CS content rather than a
 * claim about this course's own materials (#2239) — the carve-out only
 * applies when it looks CS-flavored AND doesn't name or reference a specific
 * course item ("Lecture 5", "Assignment 3", "A3") or course context ("the
 * professor", "our syllabus") the course's own materials would have to
 * answer from. Biased toward false negatives over false positives: missing
 * a general-CS case just keeps the existing safe "no-hits" reply, but wrongly
 * calling a course-specific question general risks the #1936 hallucination
 * this whole mechanism exists to prevent.
 */
export function isGeneralProgrammingQuestion(question: string): boolean {
  if (!GENERAL_CS_TOPIC_RE.test(question)) return false;
  if (extractCourseItemRefs(question).length > 0) return false;
  if (COURSE_CONTENT_CONTAINER_RE.test(question)) return false;
  if (BARE_INITIAL_ITEM_RE.test(question)) return false;
  if (COURSE_CONTEXT_WORDS_RE.test(question)) return false;
  return true;
}

export type NoCoverageInput = {
  /**
   * Default course tutor on the no-tools path, with nothing else that could
   * hold the answer: not a service-key caller (AI Tutor / Question Maker), no
   * attached file, and no tool loop that could search again or go to the web.
   */
  eligible: boolean;
  /**
   * The turn gets the course tutor rules (a student), which refuse answer
   * requests themselves. Staff don't, so their answer requests keep the fixed reply.
   */
  tutorPolicy: boolean;
  courseRagNeeded: boolean;
  /**
   * The chat already has an assistant turn. Retrieval runs on the latest
   * message alone, so "Continue" or "give an example of that" finds nothing
   * even when the conversation is grounded — empty retrieval only means "not
   * covered" on the opening question.
   */
  isFollowUp: boolean;
  question: string;
  /** The excerpts the model would actually see this turn, after the chunk and size caps. */
  excerpts: HybridRagHit[];
};

/** Why the course materials can't support this turn, or null when the model should answer. */
export function resolveNoCoverageReason(
  input: NoCoverageInput,
): "no-hits" | "uncovered-item" | null {
  if (!input.eligible || !input.courseRagNeeded) return null;
  if (
    input.tutorPolicy &&
    ANSWER_REQUEST_RE.test(input.question) &&
    !ANSWER_LOGISTICS_RE.test(input.question)
  ) {
    return null;
  }
  // A pasted question brings its own content (#1918). Students only: staff get no
  // tutor rules, so an unknown item there keeps the fixed reply (#1936).
  if (input.tutorPolicy && isPastedQuestion(input.question)) return null;
  if (input.excerpts.length === 0) {
    if (input.isFollowUp) return null;
    // #2239: a general programming/CS question isn't "missing course
    // content" — let it reach the model instead of the canned reply, same as
    // the EMPTY_COURSE_RAG_INSTRUCTION carve-out the model then sees.
    if (isGeneralProgrammingQuestion(input.question)) return null;
    return "no-hits";
  }
  if (findUncoveredCourseItemRefs(input.question, input.excerpts).length > 0) {
    return "uncovered-item";
  }
  return null;
}

/** Slide and page markers the PPTX/PDF extractors write into material text. */
const LOCATION_MARKER = /---\s*(slide|page)\s+(\d+)\s*---/gi;

type ExcerptLocation = { kind: "slide" | "page"; numbers: number[] };

/** The slides or pages an excerpt spans, read from its markers; null when it has none. */
function excerptLocation(content: string): ExcerptLocation | null {
  const markers = [...content.matchAll(LOCATION_MARKER)];
  if (markers.length === 0) return null;
  const numbers = markers.map((marker) => Number(marker[2]));
  // Text ahead of the first marker belongs to the slide before it.
  const lead = content.slice(0, markers[0].index).trim();
  if (lead && numbers[0] > 1) numbers.unshift(numbers[0] - 1);
  return { kind: markers[0][1].toLowerCase() === "slide" ? "slide" : "page", numbers };
}

/** "slide 4", "slides 3–5", "pages 2, 7–8". */
function formatLocation(kind: "slide" | "page", numbers: ReadonlySet<number>): string {
  const sorted = [...numbers].sort((a, b) => a - b);
  const runs: string[] = [];
  let start = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    if (sorted[i] === sorted[i - 1] + 1) continue;
    const end = sorted[i - 1];
    runs.push(start === end ? `${start}` : `${start}–${end}`);
    start = sorted[i];
  }
  const noun = sorted.length === 1 ? kind : `${kind}s`;
  return `${noun} ${runs.join(", ")}`;
}

/**
 * The materials a turn's answer is based on, each named once in retrieval
 * order, with the slides or pages the excerpts came from when known (#2304).
 */
export function ragSourceLabels(hits: readonly HybridRagHit[]): string[] {
  const titles: string[] = [];
  const locations = new Map<string, { kind: "slide" | "page"; numbers: Set<number> }>();
  for (const hit of hits) {
    const title = hit.materialTitle?.trim();
    if (!title) continue;
    if (!titles.includes(title)) titles.push(title);
    const location = excerptLocation(hit.content);
    if (!location) continue;
    const known = locations.get(title) ?? { kind: location.kind, numbers: new Set<number>() };
    for (const number of location.numbers) known.numbers.add(number);
    locations.set(title, known);
  }
  return titles.map((title) => {
    const location = locations.get(title);
    return location ? `${title} (${formatLocation(location.kind, location.numbers)})` : title;
  });
}
