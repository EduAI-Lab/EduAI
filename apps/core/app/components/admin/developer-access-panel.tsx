import { useEffect, useState } from "react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
} from "@eduai/ui";

import { apiFetch } from "~/hooks/api/config";
import { paginationQuery, type PaginatedResponse } from "~/hooks/api/pagination";
import type { PlatformUser } from "~/hooks/api/types";

type Developer = { id: string; name: string; email: string };

/**
 * Manage the separate developer permission. The server checks account eligibility
 * and every developer request rechecks the permission after revocation.
 */
export function DeveloperAccessPanel() {
  const [developers, setDevelopers] = useState<Developer[]>([]);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<PlatformUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ users: Developer[] }>("/api/admin/developer-access")
      .then((data) => {
        if (!cancelled) setDevelopers(data.users);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load developers");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const term = search.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const query = paginationQuery(
        { pageIndex: 0, pageSize: 8 },
        { search: term, isActive: "true" },
      );
      apiFetch<PaginatedResponse<PlatformUser>>(`/api/users?${query}`)
        .then((data) => {
          if (!cancelled) setResults(data.data);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : "Search failed");
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search]);

  async function changeAccess(user: Developer, enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/admin/developer-access", {
        method: "PATCH",
        body: JSON.stringify({ userId: user.id, enabled }),
      });
      setDevelopers((current) =>
        enabled
          ? [
              ...current.filter((entry) => entry.id !== user.id),
              { id: user.id, name: user.name, email: user.email },
            ]
          : current.filter((entry) => entry.id !== user.id),
      );
      setSearch("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change developer access");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Developer access</CardTitle>
        <CardDescription>
          Grant the API tester and temporary test-account tools to verified EduAI accounts. Platform
          roles remain unchanged.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="developer-search">Find an account</Label>
          <Input
            id="developer-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by name or email"
          />
          {search.trim().length >= 2 &&
            results.map((user) => (
              <div key={user.id} className="flex items-center justify-between gap-2">
                <span>
                  {user.name} · {user.email}
                </span>
                <Button
                  size="sm"
                  aria-label={`Grant developer access to ${user.name} (${user.email})`}
                  disabled={busy || developers.some((entry) => entry.id === user.id)}
                  onClick={() => void changeAccess(user, true)}
                >
                  Grant
                </Button>
              </div>
            ))}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {developers.length === 0 && (
          <p className="text-sm text-muted-foreground">No developer grants.</p>
        )}
        {developers.map((user) => (
          <div key={user.id} className="flex items-center justify-between gap-2">
            <span>
              {user.name} · {user.email}
            </span>
            <Button
              size="sm"
              variant="outline"
              aria-label={`Revoke developer access from ${user.name} (${user.email})`}
              disabled={busy}
              onClick={() => void changeAccess(user, false)}
            >
              Revoke
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
