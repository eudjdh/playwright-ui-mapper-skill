import { expect, test } from "@playwright/test";

test.use({ storageState: process.env.PLAYWRIGHT_STORAGE_STATE });

test("authenticated user enters the workspace from the landing page", async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await page.goto("/");

  const enterWorkspace = page.getByRole("button", {
    name: "进入工作台",
    exact: true,
  });
  await expect(enterWorkspace).toBeVisible();
  await enterWorkspace.click();

  await expect(
    page.getByRole("navigation", { name: "功能导航", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "参数设置", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "上传合同文档" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "报告分析", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/workspace(?:[?#]|$)/);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
