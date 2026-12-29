import { useState } from "react";
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@eduai/ui";
import type { MaterialCategory } from "~/lib/materials/material-category";

/** Plain-language names for each category (#1910). UNSURE is never picked, only shown. */
const CATEGORY_LABELS = {
  LECTURE: "Lecture notes",
  ASSIGNMENT: "Assignment",
  SOLUTION: "Solution",
  QUIZ: "Quiz",
  UNSURE: "Unsure",
} as const satisfies Record<MaterialCategory, string>;

const PICKABLE: readonly MaterialCategory[] = ["LECTURE", "ASSIGNMENT", "SOLUTION", "QUIZ"];

const chipClass = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium";
const chipStyle = { background: "var(--muted)", color: "var(--muted-foreground)" };

export interface MaterialCategoryControlProps {
  category: MaterialCategory;
  /** False while the category is only the keyword rules' suggestion. */
  confirmed: boolean;
  /** Instructors and above; TAs see the category read-only. */
  canEdit: boolean;
  onChange: (category: MaterialCategory) => Promise<void>;
}

/**
 * A staff material row's category (#1910), which decides how a student's course
 * chat may use the file. Picking a category confirms it, so a later Canvas
 * re-sync leaves it alone.
 */
export function MaterialCategoryControl({
  category,
  confirmed,
  canEdit,
  onChange,
}: MaterialCategoryControlProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggested = !confirmed && (
    <span className={chipClass} style={chipStyle} title="Suggested from the file name">
      Suggested
    </span>
  );

  if (!canEdit) {
    return (
      <span className="inline-flex items-center gap-1">
        <span className={chipClass} style={chipStyle}>
          {CATEGORY_LABELS[category]}
        </span>
        {suggested}
      </span>
    );
  }

  const handleChange = async (value: string) => {
    const next = PICKABLE.find((candidate) => candidate === value);
    if (!next) return;
    await save(next);
  };

  const save = async (next: MaterialCategory) => {
    setSaving(true);
    setError(null);
    try {
      await onChange(next);
    } catch {
      setError("Could not change the category. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-1">
      <Select
        value={category === "UNSURE" ? undefined : category}
        onValueChange={(value) => void handleChange(value)}
        disabled={saving}
      >
        <SelectTrigger className="h-7 w-36 text-xs" aria-label="Material category">
          <SelectValue placeholder="Choose category" />
        </SelectTrigger>
        <SelectContent>
          {PICKABLE.map((option) => (
            <SelectItem key={option} value={option}>
              {CATEGORY_LABELS[option]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {suggested}
      {/* Radix Select fires no change when the already-selected item is picked,
          so a correct suggestion is confirmed here instead. UNSURE has nothing
          to confirm: the instructor must pick a category. */}
      {!confirmed && category !== "UNSURE" && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={saving}
          aria-label={`Confirm ${CATEGORY_LABELS[category]}`}
          onClick={() => void save(category)}
        >
          Confirm
        </Button>
      )}
      {error && (
        <span role="alert" className="text-[11px] text-destructive">
          {error}
        </span>
      )}
    </span>
  );
}
