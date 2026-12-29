/**
 * #2387: fetchCoursePassages — the once-per-turn course passage fetch.
 * It must send the service key with the student's cookie, and must never trust
 * Core's split: a passage in the wrong list is dropped, never moved.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchCoursePassages } from "../../src/services/eduaiClient.js";

const passage = (category, content = `${category} text`) => ({
  content,
  materialTitle: `${category} file`,
  materialId: `m-${category}`,
  category,
});

function stubCore(body, { ok = true, status = 200 } = {}) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok,
    status,
    text: () => Promise.resolve(ok ? "" : "boom"),
    json: () => Promise.resolve(body),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  process.env.EDUAI_API_KEY = "test-service-key";
  process.env.EDUAI_BASE_URL = "http://core.test/api";
});

afterEach(() => {
  delete process.env.EDUAI_API_KEY;
  delete process.env.EDUAI_BASE_URL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchCoursePassages", () => {
  it("posts the query with the service key and cookie", async () => {
    const fetchMock = stubCore({ tutorPassages: [], supervisorPassages: [] });

    await fetchCoursePassages("off-1", "recursion\nhelp", { cookie: "session=abc" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://core.test/api/courses/off-1/material-passages");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer test-service-key");
    expect(init.headers.cookie).toBe("session=abc");
    expect(JSON.parse(init.body)).toEqual({ query: "recursion\nhelp" });
  });

  it("splits passages for the tutor and the supervisor", async () => {
    stubCore({
      tutorPassages: [passage("LECTURE"), passage("ASSIGNMENT")],
      supervisorPassages: [passage("SOLUTION"), passage("UNSURE")],
    });

    const result = await fetchCoursePassages("off-1", "q", { cookie: "c" });

    expect(result.tutor.map((p) => p.category)).toEqual(["LECTURE", "ASSIGNMENT"]);
    expect(result.supervisor.map((p) => p.category)).toEqual(["SOLUTION", "UNSURE"]);
  });

  it("drops passages in the wrong list", async () => {
    stubCore({
      tutorPassages: [passage("LECTURE"), passage("SOLUTION"), passage("QUIZ"), passage("UNSURE")],
      supervisorPassages: [passage("LECTURE"), passage("QUIZ"), passage("SOLUTION")],
    });

    const result = await fetchCoursePassages("off-1", "q", { cookie: "c" });

    expect(result.tutor.map((p) => p.category)).toEqual(["LECTURE"]);
    expect(result.supervisor.map((p) => p.category)).toEqual(["SOLUTION"]);
  });

  it("throws a 502 on a malformed response", async () => {
    stubCore({ passages: [] });

    await expect(fetchCoursePassages("off-1", "q", { cookie: "c" })).rejects.toMatchObject({
      status: 502,
    });
  });

  it("throws on a Core error status", async () => {
    stubCore(null, { ok: false, status: 403 });

    await expect(fetchCoursePassages("off-1", "q", { cookie: "c" })).rejects.toMatchObject({
      status: 403,
    });
  });
});
