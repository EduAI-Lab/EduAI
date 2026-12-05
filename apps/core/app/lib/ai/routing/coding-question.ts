/**
 * Coding questions get the larger model in course chat (#2238): on the
 * Ragged Grid beta prompt the 9B wrote code that crashed or did not compile
 * in 4 of 5 runs, a 27B in 0 of 5. Deliberately a cheap pattern check, not a
 * classifier call, so routing adds no latency.
 */

/** Java code in the message itself: fences, prints, signatures, array types. */
const CODE_IN_MESSAGE =
  /```|\bSystem\.out\.|\bpublic\s+static\b|\b(?:int|long|double|char|boolean|String)\s*\[\s*\]|\bnew\s+(?:int|long|double|char|boolean|String)\s*\[|\bvoid\s+\w+\s*\(/;

/** A request to produce or repair code. "class" and "program" count only after a code-writing verb. */
const CODE_REQUEST =
  /\b(?:write|implement|fix|debug|complete|finish|create)\b[^.?!\n]{0,60}\b(?:programs?|methods?|functions?|class(?:es)?|code|loops?|arrays?|snippets?)\b/i;

/** "show me the code": with show/give, only nouns that can't mean a lecture or a timetable. */
const CODE_SHOW_REQUEST = /\b(?:show|give)\b[^.?!\n]{0,60}\b(?:code|snippets?|methods?|loops?)\b/i;

export function isCodingQuestion(prompt: string): boolean {
  return (
    CODE_IN_MESSAGE.test(prompt) || CODE_REQUEST.test(prompt) || CODE_SHOW_REQUEST.test(prompt)
  );
}
