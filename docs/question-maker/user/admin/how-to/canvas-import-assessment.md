# Canvas LMS Import Guide

Import a Canvas quiz as a new assessment or sync a Classic Canvas question bank into Question Maker. You need a Core instructor, unit administrator, or platform administrator account with at least instructor-level access to the destination course.

## Two import flows

| Task | Where to start |
| --- | --- |
| Import a quiz as a new assessment | Course **Canvas** tab → **Import from Canvas** |
| Sync a Classic Canvas question bank | Course **Banks** tab → **Sync from Canvas** |

Connect your Canvas account under **Settings → Canvas**. For real imports, use your Canvas teacher account with permission to read the quiz or bank and its questions, and confirm that the connection is out of test mode. Fetch the Canvas course into Core and open the linked course in Question Maker. Each dialog uses that course's existing Canvas link.

## Flow 1 — Import a quiz

1. Open the linked course and select **Import from Canvas** on the **Canvas** tab. You can also start from the assessment workflow where that action is available.
2. Choose a graded quiz or graded survey from the list.
3. Pick a **primary topic** — required; every imported question gets this one topic (there's no
   per-question topic mapping on import).
4. Confirm/edit the assessment name (prefilled from the quiz title) and type.
5. Click **"Import from Canvas"**.

Question Maker creates a new assessment with one **Imported Questions** section. It imports multiple choice, true/false, essay, short answer, and fill-in-the-blank questions. It reports unsupported questions as skipped. A failed quiz import attempts to remove the partial assessment and questions. If that cleanup fails, inspect what remains before retrying.

## Flow 2 — Sync a Classic Canvas question bank

1. Open the linked course and choose **Sync from Canvas** on the **Banks** tab.
2. Choose a Canvas Assessment Question Bank.
3. Pick a **primary topic** and either an existing local bank or "Create bank from Canvas name".
4. Click **"Sync bank"**.

The same Canvas bank can be mapped to only one destination course per staff account. Re-syncing updates questions that were previously imported and adds new ones. Review the counts of created, updated, and skipped questions. A truncated result means the sync reached its pagination limit before reading the entire bank.

## What does **not** round-trip

- **Section structure** is not preserved on quiz import — every imported question lands in one
  "Imported Questions" section.
- **Topics beyond the one primary topic** you pick, difficulty, and reasoning level are not read from
  Canvas — they default (`difficulty: "medium"`) or are left for you to set afterward.
- **Reference/variant relationships** and **blueprint config** have no Canvas equivalent.
- Editing a question in Canvas after import/sync does not flow back automatically — a bank sync is
  the one path that *can* pick up Canvas-side edits, by re-syncing; quiz import is one-shot.

## Troubleshooting

- **"This course is not linked to a Canvas course"** — sync/link the course from Canvas first; neither
  dialog lets you pick a Canvas course ad hoc.
- **Questions skipped.** Review the skipped-question count and the imported questions. Matching and numerical questions are among the unsupported types. Fill-in-multiple-blanks questions become short-answer items with only the first blank's answer.
- **"This Canvas question bank is already synced to another local course"** — a bank→course mapping
  is per-instructor and permanent; sync into the original course, or ask an instructor who owns that
  mapping.
- **Import failed partway through.** Check the reported result before retrying. If automatic cleanup failed, inspect the partial assessment and questions first.
