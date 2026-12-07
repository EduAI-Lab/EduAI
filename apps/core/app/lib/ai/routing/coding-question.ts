/**
 * Coding questions get the larger model in course chat (#2238): on the
 * Ragged Grid beta prompt the 9B wrote code that crashed or did not compile
 * in 4 of 5 runs, a 27B in 0 of 5. Deliberately a cheap pattern check, not a
 * classifier call, so routing adds no latency.
 */

/** Java code in the message itself: fences, prints, signatures, array types. */
const CODE_IN_MESSAGE =
  /```|\bSystem\.out\.|\bpublic\s+static\b|\b(?:int|long|double|char|boolean|String)\s*\[\s*\]|\bnew\s+(?:int|long|double|char|boolean|String)\s*\[|\bvoid\s+\w+\s*\(/;

/**
 * "class" and "program" are also timetable words ("a class list", "the class
 * schedule"), so they only count as code when nothing else follows, or when
 * "Java" or "that/which/to/called/named" marks them as code.
 */
const CODE_OBJECT = String.raw`(?:methods?|functions?|code|loops?|arrays?|snippets?|java\s+(?:class(?:es)?|programs?)|(?:class(?:es)?|programs?)(?:\s+(?:that|which|to|called|named|in\s+java)\b|(?=\s*(?:[.,?!:]|$))))`;

/** A request to produce or repair code. */
const CODE_REQUEST = new RegExp(
  String.raw`\b(?:write|implement|fix|debug|complete|finish|create)\b[^.?!\n]{0,60}\b${CODE_OBJECT}`,
  "i",
);

/** "show me the code": with show/give, only nouns that can't mean a lecture or a timetable. */
const CODE_SHOW_REQUEST = /\b(?:show|give)\b[^.?!\n]{0,60}\b(?:code|snippets?|methods?|loops?)\b/i;

export function isCodingQuestion(prompt: string): boolean {
  return (
    CODE_IN_MESSAGE.test(prompt) || CODE_REQUEST.test(prompt) || CODE_SHOW_REQUEST.test(prompt)
  );
}
