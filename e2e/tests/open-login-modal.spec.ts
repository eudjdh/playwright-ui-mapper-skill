import { expect, test } from "@playwright/test";

test("login dialog opens with credential fields and closes", async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await page.goto("/");

  const loginButton = page.getByRole("button", { name: "登录", exact: true });
  await expect(loginButton).toBeVisible();
  await loginButton.click();

  await expect(
    page.getByRole("heading", { name: "登录账户", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "用户名", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "密码", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "验证码", exact: true }),
  ).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);

  await page.getByRole("button", { name: "关闭登录窗口", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "登录账户", exact: true }),
  ).toBeHidden();
});
