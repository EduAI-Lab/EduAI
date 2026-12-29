-- Course material categories (#1910/#1914).
--
-- A student's course chat uses each kind of material differently: lecture notes
-- are cited, assignments and solutions only guide, quizzes are never searched.
-- New rows get a category from `suggestMaterialCategory` (app/lib/materials/
-- material-category.ts) on create; an instructor confirms or changes it.
CREATE TYPE "MaterialCategory" AS ENUM ('LECTURE', 'ASSIGNMENT', 'SOLUTION', 'QUIZ', 'UNSURE');

ALTER TABLE "course_materials"
  ADD COLUMN "category" "MaterialCategory" NOT NULL DEFAULT 'UNSURE',
  ADD COLUMN "categoryConfirmedAt" TIMESTAMP(3),
  ADD COLUMN "categoryConfirmedBy" TEXT;

-- Backfill existing rows here rather than in a script someone must remember to
-- run: left at UNSURE, every existing lecture note would stop counting as a
-- student source on deploy day. These patterns mirror suggestMaterialCategory
-- rule for rule (title only; old rows have no separate filename), and
-- material-category-backfill.integration.test.ts runs this exact statement
-- against the TypeScript rules to keep the two in step. First match wins:
-- solution, a weak solution word (key/keys/worked) with no lecture word,
-- practice exam (guided like an assignment), quiz/exam, assignment, lecture,
-- else UNSURE. The title is read as written and again split at camelCase and
-- letter/digit boundaries (Assignment1Solutions), as normalize() does.
-- backfill:start
UPDATE "course_materials" AS cm
SET "category" = (
  CASE
    WHEN n.t ~ '\y(solutions?|soln|sol|answer key|answers?|solved|completed|marked|marking scheme|rubric)\y' THEN 'SOLUTION'
    WHEN n.t ~ '\y(keys?|worked)\y'
      AND n.t !~ '\y(lecture\d*|lectures|slides?|notes|week\d*|chapter\d*|ch\d*|module\d*|unit\d*|intro|introduction|overview|syllabus|outline|l\d+)\y' THEN 'SOLUTION'
    WHEN n.t ~ '\y(quiz\d*|quizzes|midterm\d*|exam\d*|exams|final exam|test ?\d+)\y'
      AND n.t ~ '\y(practice|sample|review|past|mock)\y' THEN 'ASSIGNMENT'
    WHEN n.t ~ '\y(quiz\d*|quizzes|midterm\d*|exam\d*|exams|final exam|test ?\d+)\y' THEN 'QUIZ'
    WHEN n.t ~ '\y(assignment\d*|assignments|homework\d*|hw\d*|lab\d*|labs|problem set|pset\d*|worksheet|a\d+)\y' THEN 'ASSIGNMENT'
    WHEN n.t ~ '\y(lecture\d*|lectures|slides?|notes|week\d*|chapter\d*|ch\d*|module\d*|unit\d*|intro|introduction|overview|syllabus|outline|l\d+)\y' THEN 'LECTURE'
    ELSE 'UNSURE'
  END
)::"MaterialCategory"
FROM (
  SELECT
    "id",
    regexp_replace(lower("title"), '[_.-]+', ' ', 'g') || ' ' || regexp_replace(
      lower(regexp_replace(regexp_replace(regexp_replace(
        "title", '([a-z])([A-Z])', '\1 \2', 'g'),
        '([A-Za-z])([0-9])', '\1 \2', 'g'),
        '([0-9])([A-Za-z])', '\1 \2', 'g')),
      '[_.-]+', ' ', 'g'
    ) AS t
  FROM "course_materials"
) AS n
WHERE n."id" = cm."id" AND cm."categoryConfirmedAt" IS NULL;
-- backfill:end
