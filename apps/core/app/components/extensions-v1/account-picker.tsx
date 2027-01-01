/** Registrar account search. Selection is a proposal and the server rechecks eligibility on write. */
import { useEffect, useId, useState } from "react";
import { z } from "zod";

const accountSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string(),
  eligible: z.boolean(),
  reason: z.string().nullable(),
});
export type RegistryAccount = z.infer<typeof accountSchema>;
const resultsSchema = z.object({
  items: z.array(accountSchema),
  page: z.number(),
  hasMore: z.boolean(),
});

/** Search is bounded and cancelled on query, purpose or eligibility-context changes. */
export function AccountPicker({
  label,
  value,
  onChange,
  context,
  disabled = false,
}: {
  label: string;
  value: RegistryAccount | null;
  onChange: (value: RegistryAccount | null) => void;
  context:
    | { purpose: "owner" }
    | { purpose: "assignment"; extensionId: string; roleId: string; resourceId: string };
  disabled?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<RegistryAccount[]>([]);
  const [more, setMore] = useState(false);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [active, setActive] = useState(-1);
  const purpose = context.purpose;
  const extensionId = context.purpose === "assignment" ? context.extensionId : "";
  const roleId = context.purpose === "assignment" ? context.roleId : "";
  const resourceId = context.purpose === "assignment" ? context.resourceId : "";
  const enabled =
    !disabled && query.trim().length >= 2 && (purpose === "owner" || !!(roleId && resourceId));
  useEffect(() => {
    setItems([]);
    setMore(false);
    setActive(-1);
    if (!enabled) {
      setStatus("idle");
      return;
    }
    const controller = new AbortController();
    setStatus("loading");
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ q: query.trim(), page: String(page), purpose });
      if (purpose === "assignment") {
        params.set("extensionId", extensionId);
        params.set("roleId", roleId);
        params.set("resourceId", resourceId);
      }
      void fetch("/api/extensions/v1/registry/accounts?" + params, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) throw Error();
          const result = resultsSchema.parse(await res.json());
          if (!controller.signal.aborted) {
            setItems(result.items);
            setMore(result.hasMore);
            setStatus("ready");
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setStatus("error");
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, query, page, purpose, extensionId, roleId, resourceId]);
  function choose(account: RegistryAccount) {
    if (!account.eligible) return;
    onChange(account);
    setQuery("");
    setPage(1);
    setActive(-1);
  }
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {value && (
        <p className="text-sm">
          {value.name || value.email} · {value.email}{" "}
          <button
            type="button"
            disabled={disabled}
            className="underline"
            onClick={() => onChange(null)}
          >
            Clear selection
          </button>
        </p>
      )}
      <input
        id={id}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={items.length > 0}
        aria-controls={id + "-list"}
        aria-activedescendant={active >= 0 ? id + "-option-" + active : undefined}
        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
        placeholder="Search by name or email"
        maxLength={100}
        disabled={disabled}
        value={query}
        onChange={(e) => {
          if (value) onChange(null);
          setQuery(e.target.value);
          setPage(1);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && items.length) {
            e.preventDefault();
            setActive((i) => Math.min(i + 1, items.length - 1));
          }
          if (e.key === "ArrowUp" && items.length) {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          }
          if (e.key === "Enter") {
            e.preventDefault();
            if (active >= 0 && items[active]) choose(items[active]);
          }
          if (e.key === "Escape") {
            setQuery("");
            setPage(1);
          }
        }}
      />
      <p className="text-xs text-muted-foreground" role="status">
        {status === "loading"
          ? "Searching…"
          : status === "error"
            ? "Search failed. Change the search to retry."
            : status === "ready" && !items.length
              ? "No matching accounts."
              : "Enter at least two characters."}
      </p>
      <ul id={id + "-list"} role="listbox" aria-label={label + " results"}>
        {items.map((account, index) => (
          <li
            key={account.id}
            id={id + "-option-" + index}
            role="option"
            aria-selected={active === index}
            aria-disabled={!account.eligible}
          >
            <button
              type="button"
              disabled={!account.eligible}
              className={"block w-full text-left text-sm " + (active === index ? "bg-muted" : "")}
              onClick={() => choose(account)}
            >
              {account.name || account.email} · {account.email}
              {!account.eligible && " · " + (account.reason || "Ineligible")}
            </button>
          </li>
        ))}
      </ul>
      {page > 1 && (
        <button type="button" className="underline text-sm" onClick={() => setPage(page - 1)}>
          Previous results
        </button>
      )}
      {more && (
        <button type="button" className="underline text-sm" onClick={() => setPage(page + 1)}>
          Next results
        </button>
      )}
    </div>
  );
}
