// @vitest-environment node
//
// #1910/#1914: the material-category migration backfills existing rows in SQL
// so course chat keeps working on deploy day without anyone running a script.
// The SQL must agree with `suggestMaterialCategory` (the rule every new upload
// and Canvas sync uses), and it must never touch a category an instructor
// confirmed. Runs the migration's own UPDATE against real Postgres.

import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "~/lib/prisma.server";
import { suggestMaterialCategory } from "~/lib/materials/material-category";
import { cleanupRbac, seedCourse } from "../helpers/rbac";
import { seedMaterial } from "../helpers/materials";
import { seedTestDisciplines } from "../helpers/disciplines";

const MIGRATIONS_DIR = resolve(__dirname, "../../../prisma/migrations");

/** The backfill UPDATE, between its marker comments in the migration. */
function backfillSql(): string {
  const dir = readdirSync(MIGRATIONS_DIR).find((name) => name.endsWith("_material_category"));
  if (!dir) throw new Error("material_category migration not found");
  const sql = readFileSync(resolve(MIGRATIONS_DIR, dir, "migration.sql"), "utf8");
  const match = sql.match(/-- backfill:start\n([\s\S]*?)-- backfill:end/);
  if (!match) throw new Error("backfill markers not found in migration");
  return match[1];
}

const TITLES = [
  "Assignment 2 Solutions",
  "Practice Midterm Solutions",
  "Quiz 3 Answer Key",
  "Lab 4 marking scheme",
  "hw1_soln.pdf",
  "A2 Key",
  "a2_key.pdf",
  "Assignment 2 answer",
  "HW3 worked",
  "HW4 solved",
  "Lab 4 completed",
  "Midterm marked",
  "Keyboard shortcuts lecture",
  "Assignment1Solutions.pdf",
  "Quiz2Solutions.pdf",
  "Lab3sol.pdf",
  "Lecture6Slides.pptx",
  "Lecture 6 - Primary and Foreign Keys",
  "Week 4 worked examples",
  "Week 5 answer key",
  "Worked examples",
  "a1b2C3dEf",
  "Practice Midterm",
  "Sample Exam",
  "Test 1 Review",
  "Past Final Exam 2023",
  "Quiz 1",
  "midterm2.pdf",
  "Final Exam",
  "Test 2",
  "Week 9 test-driven development",
  "lecture_08_t-test",
  "Lecture 8 - Hypothesis Test",
  "Assignment 2 test cases",
  "Assignment 3",
  "Homework 5",
  "Lab 2",
  "pset4.pdf",
  "A2",
  "Lecture 4 - Recursion",
  "Week 3 Slides",
  "ch2.pdf",
  "L7 Stack frames",
  "Course Intro",
  "cosc211_w4.pdf",
  "Syllabus",
  "COSC 211 — Course Overview",
  "Course outline",
  "Programming contest results",
  "Labelled diagrams",
  "Solar system",
];

const seededCourseIds: string[] = [];

beforeAll(async () => {
  await seedTestDisciplines();
});

afterAll(async () => {
  await prisma.courseMaterial.deleteMany({ where: { courseId: { in: seededCourseIds } } });
  await cleanupRbac({ courseIds: seededCourseIds });
  await prisma.$disconnect();
});

describe("material_category migration backfill", () => {
  it("assigns every unconfirmed row the category the TypeScript rules suggest", async () => {
    const course = await seedCourse({});
    seededCourseIds.push(course.id);
    const materials = [];
    for (const title of TITLES) materials.push(await seedMaterial({ courseId: course.id, title }));

    await prisma.$executeRawUnsafe(backfillSql());

    const rows = await prisma.courseMaterial.findMany({
      where: { courseId: course.id },
      select: { title: true, category: true },
    });
    const actual = Object.fromEntries(rows.map((r) => [r.title, r.category]));
    const expected = Object.fromEntries(TITLES.map((t) => [t, suggestMaterialCategory(t, "")]));
    expect(actual).toEqual(expected);
    expect(materials).toHaveLength(TITLES.length);
  });

  it("leaves a confirmed category alone", async () => {
    const course = await seedCourse({});
    seededCourseIds.push(course.id);
    const material = await seedMaterial({ courseId: course.id, title: "Quiz 1" });
    await prisma.courseMaterial.update({
      where: { id: material.id },
      data: { category: "LECTURE", categoryConfirmedAt: new Date() },
    });

    await prisma.$executeRawUnsafe(backfillSql());

    const row = await prisma.courseMaterial.findUniqueOrThrow({ where: { id: material.id } });
    expect(row.category).toBe("LECTURE");
  });
});
