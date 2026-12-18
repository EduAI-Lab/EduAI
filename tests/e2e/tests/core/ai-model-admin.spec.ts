// #2390: use a disposable provider so browser edits never change a shared fleet model.
import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { CORE_URL } from "../../playwright.config";
import { createAdmin } from "../helpers/auth";

test("admin validates request limits and persists tool dependencies", async ({ page }) => {
  const api = page.request;
  await createAdmin(api, { prefix: "model-admin" });
  const name = "registry-" + randomUUID();
  const provider = await api.post(CORE_URL + "/api/ai-providers", {
    data: { name, displayName: name, description: "Browser test", requiresApiKey: false },
  });
  expect(provider.status()).toBe(201);
  const { id: providerId } = await provider.json();
  try {
    const model = await api.post(CORE_URL + "/api/ai-models", {
      data: {
        providerId,
        modelId: name,
        name,
        description: "Browser test",
        type: "CHAT",
        maxTokens: 128,
        contextWindowTokens: 512,
        supportsTools: true,
        supportsParallelTools: true,
        inputPricing: 5,
        outputPricing: 15,
      },
    });
    expect(model.status()).toBe(201);
    await page.goto(CORE_URL + "/admin/ai-models");
    const openEditor = async () => {
      await page.getByLabel("Search models").fill(name);
      await page.getByRole("button", { name: "Edit " + name }).click();
    };
    await openEditor();
    const limit = page.getByLabel("Max Request Tokens");
    const save = page.getByRole("button", { name: "Update Model" });
    for (const invalid of ["0", "-2", "513"]) {
      await limit.fill(invalid);
      await expect(save).toBeDisabled();
      await expect(limit).toHaveAttribute("aria-invalid", "true");
    }
    await limit.fill("512");
    await page.getByLabel("Function calling", { exact: true }).click();
    await expect(page.getByLabel("Parallel tool calling")).toBeDisabled();
    await save.click();
    await expect(save).toBeHidden();
    await page.reload();
    await openEditor();
    await expect(limit).toHaveValue("512");
    await expect(page.getByLabel("Parallel tool calling")).not.toBeChecked();
  } finally {
    await api.delete(CORE_URL + "/api/ai-providers/" + providerId);
  }
});
