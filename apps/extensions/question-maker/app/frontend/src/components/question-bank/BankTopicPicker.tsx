import type { Topic } from "../../types/topic";

interface BankTopicPickerProps {
  label: string;
  topics: Topic[];
  selected: string[];
  onChange: (topicIds: string[]) => void;
  disabled?: boolean;
}

export function BankTopicPicker({
  label,
  topics,
  selected,
  onChange,
  disabled,
}: BankTopicPickerProps) {
  return (
    <fieldset
      className="min-w-0 space-y-2 rounded-md border border-border p-2 text-sm"
      disabled={disabled}
    >
      <legend className="px-1 font-medium">{label}</legend>
      {topics.length ? (
        <div className="max-h-28 space-y-1 overflow-y-auto">
          {topics.map((topic) => (
            <label key={topic.id} className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={selected.includes(topic.id)}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...selected, topic.id]
                      : selected.filter((id) => id !== topic.id),
                  )
                }
              />
              {topic.name}
            </label>
          ))}
        </div>
      ) : (
        <p className="text-muted-foreground">No course topics available.</p>
      )}
    </fieldset>
  );
}
