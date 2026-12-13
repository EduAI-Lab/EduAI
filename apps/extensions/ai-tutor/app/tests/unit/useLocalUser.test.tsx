import { renderHook, act, waitFor } from "@testing-library/react";
import { render, screen } from "@testing-library/react";
import { AuthProvider, useLocalUser } from "~/hooks/useLocalUser";
import type { AuthUser } from "~/hooks/useLocalUser";
import { PreviewNotice } from "~/components/PreviewNotice";

// Mock the api module. `ApiNetworkError` is re-exported from the real module
// (not stubbed) so `err instanceof ApiNetworkError` checks in useLocalUser
// still work against errors thrown by the mocked `me()`.
vi.mock("~/lib/api", async () => {
  const actual = await vi.importActual<typeof import("~/lib/api")>("~/lib/api");
  return {
    ApiNetworkError: actual.ApiNetworkError,
    default: {
      me: vi.fn().mockResolvedValue({ user: null }),
      logout: vi.fn().mockResolvedValue({ ok: true }),
    },
  };
});

import api, { ApiNetworkError } from "~/lib/api";
import { getApiKeysStorageKey, saveApiKeysToStorage } from "~/lib/provider-keys";

// Reset call history (not the mockResolvedValue default) between tests so
// call-count assertions aren't polluted by earlier tests' `api.me()` calls.
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

const testUser: AuthUser = { id: "test-1", name: "Test User", role: "STUDENT" };

function makeWrapper(initialUser: AuthUser | null) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <AuthProvider initialUser={initialUser}>{children}</AuthProvider>;
  };
}

describe("useLocalUser", () => {
  it("throws when used outside AuthProvider", () => {
    // Suppress React error boundary console output
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => {
      renderHook(() => useLocalUser());
    }).toThrow("useLocalUser must be used within an AuthProvider");

    spy.mockRestore();
  });

  it("returns context value when used inside AuthProvider", () => {
    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(testUser),
    });

    expect(result.current.user).toEqual(testUser);
    expect(result.current.saveAuth).toEqual(expect.any(Function));
    expect(result.current.logout).toEqual(expect.any(Function));
    expect(result.current.setUser).toEqual(expect.any(Function));
  });
});

describe("AuthProvider", () => {
  it("loads the learner notice from /me and checks the session again when the tab regains focus", async () => {
    const preview = {
      courseId: "course",
      courseName: "Algebra",
      expiresAt: "2030-01-01T00:00:00Z",
    };
    const user = { ...testUser, email: "learner@example.test", preview };
    vi.mocked(api.me).mockResolvedValueOnce({ user }).mockResolvedValueOnce({ user });
    const { result } = renderHook(() => useLocalUser(), { wrapper: makeWrapper(null) });
    await waitFor(() => expect(result.current.user?.preview).toEqual(preview));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(api.me).toHaveBeenCalledTimes(2));
  });

  it("marks the Tutor tab and links back to Core confirmation only for a preview session", () => {
    const preview = { courseId: "c/2", courseName: "Algebra", expiresAt: "2030-01-01T00:00:00Z" };
    const { unmount } = render(
      <AuthProvider initialUser={{ ...testUser, preview }}>
        <PreviewNotice />
      </AuthProvider>,
    );
    expect(document.title).toBe("Student view · Algebra | AI Tutor");
    expect(screen.getByRole("link", { name: "Exit preview" })).toHaveAttribute(
      "href",
      expect.stringMatching(/\/student-preview\/c%2F2$/),
    );
    unmount();
    render(
      <AuthProvider initialUser={testUser}>
        <PreviewNotice />
      </AuthProvider>,
    );
    expect(screen.queryByRole("link", { name: "Exit preview" })).toBeNull();
  });
  it("renders children", () => {
    render(
      <AuthProvider initialUser={null}>
        <div data-testid="child">Hello</div>
      </AuthProvider>,
    );

    expect(screen.getByTestId("child")).toBeInTheDocument();
    expect(screen.getByTestId("child")).toHaveTextContent("Hello");
  });

  it("with initialUser sets user immediately", () => {
    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(testUser),
    });

    expect(result.current.user).toEqual(testUser);
  });

  it("with initialUser has isInitializing=false", () => {
    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(testUser),
    });

    expect(result.current.isInitializing).toBe(false);
  });

  it("without initialUser starts with isInitializing=true", async () => {
    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(null),
    });

    // Initially isInitializing is true (before the me() call resolves)
    expect(result.current.isInitializing).toBe(true);

    // Wait for the me() call to resolve and isInitializing to become false
    await waitFor(() => {
      expect(result.current.isInitializing).toBe(false);
    });
  });

  it("retries on ApiNetworkError instead of treating the caller as logged out", async () => {
    const meMock = api.me as ReturnType<typeof vi.fn>;
    meMock
      .mockRejectedValueOnce(new ApiNetworkError())
      .mockRejectedValueOnce(new ApiNetworkError())
      .mockResolvedValueOnce({
        user: { id: "retry-1", name: "Retry User", role: "STUDENT" },
      });

    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(null),
    });

    await waitFor(
      () => {
        expect(result.current.isInitializing).toBe(false);
      },
      { timeout: 5000 },
    );

    expect(meMock).toHaveBeenCalledTimes(3);
    expect(result.current.user).toEqual({
      id: "retry-1",
      name: "Retry User",
      email: undefined,
      role: "STUDENT",
      authorizedUnits: undefined,
    });
  });

  it("surfaces a persistent dependency outage instead of treating it as logout", async () => {
    const meMock = api.me as ReturnType<typeof vi.fn>;
    meMock.mockRejectedValue(new ApiNetworkError());

    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(null),
    });

    await waitFor(
      () => {
        expect(result.current.isInitializing).toBe(false);
      },
      { timeout: 6000 },
    );

    expect(meMock).toHaveBeenCalledTimes(5);
    expect(result.current.user).toBeNull();
    expect(result.current.authError).toBe("Authentication service unavailable");
  });

  it("gives up and treats the caller as logged out on a non-network error", async () => {
    const meMock = api.me as ReturnType<typeof vi.fn>;
    meMock.mockRejectedValueOnce(new Error("Authentication required"));

    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(null),
    });

    await waitFor(() => {
      expect(result.current.isInitializing).toBe(false);
    });

    expect(meMock).toHaveBeenCalledTimes(1);
    expect(result.current.user).toBeNull();
    expect(result.current.authError).toBeNull();
  });

  it("saveAuth updates the user", () => {
    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(testUser),
    });

    const newUser: AuthUser = { id: "test-2", name: "New User", role: "INSTRUCTOR" };

    act(() => {
      result.current.saveAuth(newUser);
    });

    expect(result.current.user).toEqual(newUser);
  });

  it("logout sets user to null", async () => {
    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(testUser),
    });

    expect(result.current.user).toEqual(testUser);

    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.user).toBeNull();
  });

  it("after logout, user is null and can saveAuth again", async () => {
    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(testUser),
    });

    // Logout first
    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.user).toBeNull();

    // Save a new user after logout
    const newUser: AuthUser = { id: "test-3", name: "Another User", role: "TA" };

    act(() => {
      result.current.saveAuth(newUser);
    });

    expect(result.current.user).toEqual(newUser);
  });

  it("clears local provider keys but keeps the user and propagates a logout failure", async () => {
    const logoutError = new Error("Logout service unavailable");
    const logoutMock = api.logout as ReturnType<typeof vi.fn>;
    logoutMock.mockRejectedValueOnce(logoutError);
    saveApiKeysToStorage(testUser.id, { google: "student-secret" });

    const { result } = renderHook(() => useLocalUser(), {
      wrapper: makeWrapper(testUser),
    });
    let caught: unknown;

    await act(async () => {
      try {
        await result.current.logout();
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBe(logoutError);
    expect(result.current.user).toEqual(testUser);
    expect(localStorage.getItem(getApiKeysStorageKey(testUser.id))).toBeNull();
  });
});
