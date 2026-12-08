/**
 * Coding questions get the larger model in course chat (#2238): on the
 * Ragged Grid beta prompt the 9B wrote code that crashed or did not compile
 * in 4 of 5 runs, a 27B in 0 of 5. Deliberately a cheap pattern check, not a
 * classifier call, so routing adds no latency.
 */

/** Java code in the message itself: fences, prints, signatures, array types. */
const CODE_IN_MESSAGE =
  /```|\bSystem\.out\.|\bpublic\s+static\b|\b(?:int|long|double|char|boolean|String)\s*\[\s*\]|\bnew\s+(?:int|long|double|char|boolean|String)\s*\[|\bvoid\s+\w+\s*\(/;

/** Words that may sit between the verb and what it acts on: "fix my recursive method". */
const MODIFIER = String.raw`(?:a|an|the|my|this|that|our|your|some|me|java|python|recursive|simple|small|short|new|helper|static|main|working|basic|nested|while|for|do-while)`;

/**
 * "class", "program", "method" and "function" are also everyday course words
 * ("a class list", "the exchange program", "the methods section"), so they
 * count only when a code-like word follows or the clause ends there.
 */
const CODE_FOLLOWER = String.raw`(?:\s+(?:that|which|so|called|named|in\s+(?:java|python))\b|\s+to\s+(?:print|read|compute|calculate|return|sort|find|count|check|store|sum|reverse|add|search)\b|(?=\s*(?:[.,?!:;]|$)))`;

/** "course code", "join code", "access code": platform words, not source code. */
const NOT_SOURCE_CODE = String.raw`(?<!\b(?:course|join|access|enrol|enroll|enrolment|enrollment|invite|invitation|promo|discount|class|section)\s)`;

const CODE_OBJECT = String.raw`(?:${NOT_SOURCE_CODE}code(?!\s+of\b)\b|snippets?\b|loops?\b|arrays?\b|(?:methods?|functions?|class(?:es)?|programs?)${CODE_FOLLOWER})`;

/** A request to produce or repair code: the verb, up to three modifiers, then the object. */
const CODE_REQUEST = new RegExp(
  String.raw`\b(?:write|implement|fix|debug|complete|finish|create)\s+(?:${MODIFIER}\s+){0,3}${CODE_OBJECT}`,
  "i",
);

/** "show me the code for a while loop": only code-only nouns, never "code of conduct". */
const CODE_SHOW_REQUEST = new RegExp(
  String.raw`\b(?:show|give)\b[^.?!\n]{0,40}\b(?:${NOT_SOURCE_CODE}code(?!\s+of\b)|snippets?|loops?)\b`,
  "i",
);

export function isCodingQuestion(prompt: string): boolean {
  return (
    CODE_IN_MESSAGE.test(prompt) || CODE_REQUEST.test(prompt) || CODE_SHOW_REQUEST.test(prompt)
  );
}
