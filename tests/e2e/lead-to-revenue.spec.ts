import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * The end-to-end business scenario from the specification, driven entirely through the UI of a
 * running stack (web + worker):
 *
 *  1. A website form is submitted               2. a lead is created
 *  3. it is assigned to the sales executive     4. a welcome message is queued (sandbox)
 *  5. a follow-up task is created               6. the executive updates the lead stage
 *  7. a conditional automation runs             8. the lead is converted to a customer
 *  9. the deal is marked won                    10. a quotation and an invoice are generated
 * 11. the dashboard reflects revenue and conversion
 *
 * A fresh organisation is registered for every run (tenant-isolated from demo data).
 */

const run = Date.now().toString(36);
const OUTBOX = process.env.E2E_OUTBOX_DIR ?? path.join(process.cwd(), ".data", "outbox");
const admin = { name: "Ananya Admin", email: `e2e-admin-${run}@example.com`, password: "Orbit-E2E-admin-42", org: `E2E Traders ${run}` };
const exec = { name: "Sahil Sales", email: `e2e-exec-${run}@example.com`, password: "Orbit-E2E-exec-42" };
const visitor = { first: "Priya", last: `Visitor${run}`, email: `e2e-visitor-${run}@example.com`, phone: "+91 98111 00222", company: `Visitor Traders ${run}` };
const visitorName = `${visitor.first} ${visitor.last}`;
const dealTitle = `E2E deal ${run}`;

async function outboxLink(email: string, contains: string): Promise<string> {
  let found: string | null = null;
  await expect
    .poll(
      async () => {
        const files = (await readdir(OUTBOX).catch(() => [] as string[])).filter((f) => f.includes(email)).sort().reverse();
        for (const f of files) {
          const mail = JSON.parse(await readFile(path.join(OUTBOX, f), "utf8")) as { text: string };
          const url = mail.text.match(/https?:\/\/\S+/g)?.find((u) => u.includes(contains));
          if (url) {
            found = url;
            return true;
          }
        }
        return false;
      },
      { timeout: 30_000, message: `sandbox email to ${email} containing ${contains}` },
    )
    .toBe(true);
  // Links use APP_URL; follow them on the server under test.
  const u = new URL(found!);
  return `${u.pathname}${u.search}`;
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/(overview|onboarding|tasks|leads)/, { timeout: 120_000 });
}

/** Reloads until `text` is visible – for results produced asynchronously by the worker. */
async function eventually(page: Page, url: string, text: string | RegExp, timeout = 90_000) {
  await expect
    .poll(
      async () => {
        await page.goto(url);
        return page.getByText(text).first().isVisible();
      },
      { timeout, intervals: [1_000, 2_000, 3_000], message: `waiting for "${text}" on ${url}` },
    )
    .toBe(true);
}

async function newPage(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  return context.newPage();
}

test("form submission → lead → automations → customer → won deal → invoice → dashboard", async ({ browser }) => {
  const adminPage = await newPage(browser);
  const execPage = await newPage(browser);

  await test.step("register a new organisation and verify the admin's email", async () => {
    await adminPage.goto("/register");
    await adminPage.fill("#name", admin.name);
    await adminPage.fill("#email", admin.email);
    await adminPage.fill("#organizationName", admin.org);
    await adminPage.fill("#password", admin.password);
    await adminPage.getByRole("button", { name: "Create account" }).click();
    await expect(adminPage.getByText("Verify your email")).toBeVisible();
    await adminPage.goto(await outboxLink(admin.email, "verify"));
    await signIn(adminPage, admin.email, admin.password);
  });

  await test.step("invite a sales executive, who joins through the invitation link", async () => {
    await adminPage.goto("/team");
    await adminPage.getByRole("button", { name: "Invite member" }).click();
    await adminPage.fill("#invite-email", exec.email);
    await adminPage.selectOption("#invite-role", { label: "Sales Executive" });
    await adminPage.locator("button[type=submit][form=invite-form]").click();
    const invitePath = await outboxLink(exec.email, "/invite/");
    await adminPage.keyboard.press("Escape");

    await execPage.goto(invitePath);
    await execPage.getByRole("link", { name: "Create your account" }).click();
    await execPage.fill("#name", exec.name);
    await execPage.fill("#password", exec.password);
    await execPage.getByRole("button", { name: `Join ${admin.org}` }).click();
    await execPage.waitForURL(/\/(overview|login)/, { timeout: 60_000 });
    if (execPage.url().includes("/login")) await signIn(execPage, exec.email, exec.password);
  });

  await test.step("activate automations from templates", async () => {
    for (const template of ["Welcome new leads", "Call interested leads", "Deal won → onboarding"]) {
      await adminPage.goto("/automations");
      await adminPage.getByRole("button", { name: "New workflow" }).click();
      await adminPage.getByRole("radio", { name: new RegExp(`^${template.replace(/[→]/g, ".")}`) }).click();
      await adminPage.getByRole("button", { name: "Create", exact: true }).click();
      await adminPage.waitForURL(/\/automations\/[^/]+$/);
      await adminPage.getByRole("button", { name: "Publish" }).click();
      await expect(adminPage.getByText(/Active · v1/)).toBeVisible();
    }
  });

  let formPath = "";
  await test.step("publish a website form", async () => {
    await adminPage.goto("/forms");
    await adminPage.getByRole("button", { name: "New form" }).first().click();
    await adminPage.fill("#nf-name", "Website enquiries");
    await adminPage.getByRole("button", { name: "Create form" }).click();
    await adminPage.waitForURL(/\/forms\/[^/]+$/);
    await adminPage.getByRole("tab", { name: /Settings/ }).click();
    const active = adminPage.locator("#fs-active");
    if ((await active.getAttribute("aria-checked")) !== "true") {
      await active.click();
      await adminPage.getByRole("button", { name: "Save settings" }).click();
      await expect(adminPage.getByText(/saved/i).first()).toBeVisible();
    }
    await adminPage.getByRole("tab", { name: /Share/ }).click();
    const url = new URL(await adminPage.getByRole("textbox", { name: "Public link" }).inputValue());
    formPath = url.pathname;
  });

  await test.step("1–2: a visitor submits the form and a lead is created", async () => {
    const visitorPage = await newPage(browser);
    await visitorPage.goto(formPath);
    await visitorPage.getByLabel(/First name/).fill(visitor.first);
    await visitorPage.getByLabel(/Last name/).fill(visitor.last);
    await visitorPage.getByLabel(/Email/).fill(visitor.email);
    await visitorPage.getByLabel(/Phone/).fill(visitor.phone);
    await visitorPage.getByLabel(/Company/).fill(visitor.company);
    await visitorPage.getByLabel(/Message/).fill("We need an annual maintenance contract for 12 air conditioners.");
    await visitorPage.waitForTimeout(2_500); // human-speed fill (the timing token rejects instant bots)
    await visitorPage.getByRole("button", { name: "Submit" }).click();
    await expect(visitorPage.getByText(/thank/i).first()).toBeVisible();
    await visitorPage.context().close();

    await eventually(adminPage, `/leads?q=${encodeURIComponent(visitor.last)}`, visitorName);
  });

  let leadUrl = "";
  await test.step("3: the lead is assigned to the sales executive", async () => {
    await adminPage.getByRole("link", { name: visitorName }).first().click();
    await adminPage.waitForURL(/\/leads\/[^/]+$/);
    leadUrl = new URL(adminPage.url()).pathname;
    await expect(adminPage.locator("#lead-owner option:checked")).toHaveText(new RegExp(exec.name));
  });

  await test.step("4: the welcome email is queued and recorded in sandbox mode", async () => {
    await eventually(adminPage, `/inbox?q=${encodeURIComponent(visitor.email)}`, visitorName);
    await adminPage.getByText(visitorName).first().click();
    await expect(adminPage.getByText(`Thanks for reaching out, ${visitor.first}`).first()).toBeVisible();
    await expect(adminPage.getByText("Sandbox – not delivered").first()).toBeVisible();
  });

  await test.step("5: a follow-up task is created for the executive", async () => {
    await eventually(execPage, "/tasks?view=mine", `Follow up with ${visitorName}`);
  });

  await test.step("6–7: the executive moves the lead to Interested and the conditional automation runs", async () => {
    await execPage.goto(leadUrl);
    await execPage.selectOption("#lead-stage", { label: "Interested" });
    // Wait for the server action to finish (stage history shows the move) before navigating away.
    await expect(execPage.locator("li").filter({ hasText: /→\s*Interested/ }).first()).toBeVisible();
    await eventually(execPage, "/tasks?view=mine", `Call ${visitorName} about next steps`);
  });

  let dealUrl = "";
  await test.step("8: the executive converts the lead into a customer with a deal", async () => {
    await execPage.goto(leadUrl);
    await execPage.getByRole("button", { name: "Convert" }).click();
    await execPage.getByRole("checkbox", { name: /customer/i }).check();
    await execPage.fill("#dealTitle", dealTitle);
    await execPage.fill("#dealValue", "150000");
    await execPage.getByRole("button", { name: "Convert lead" }).click();
    await execPage.getByRole("button", { name: "Open deal" }).click();
    await execPage.waitForURL(/\/deals\/[^/]+$/);
    dealUrl = new URL(execPage.url()).pathname;
    await expect(execPage.getByText(dealTitle).first()).toBeVisible();
  });

  await test.step("9: the deal is marked won and the onboarding automation runs", async () => {
    await execPage.getByRole("button", { name: "Won", exact: true }).click();
    await expect(execPage.getByRole("button", { name: "Won", exact: true })).toHaveCount(0); // only open deals offer it
    await eventually(execPage, "/tasks?view=mine", `Kick-off call: ${dealTitle}`);
    await eventually(adminPage, `/inbox?q=${encodeURIComponent(visitor.email)}`, visitorName);
    await adminPage.getByText(visitorName).first().click();
    await expect(adminPage.getByText(`Welcome aboard, ${visitor.first}!`).first()).toBeVisible();
  });

  let quotationUrl = "";
  await test.step("10a: the executive creates and accepts a quotation from the deal", async () => {
    await execPage.goto(dealUrl);
    await execPage.getByRole("link", { name: "Create quotation" }).click();
    await execPage.waitForURL(/\/quotations\/new/);
    await execPage.getByRole("button", { name: "Create quotation" }).click();
    await execPage.waitForURL(/\/quotations\/(?!new)[^/]+$/);
    quotationUrl = new URL(execPage.url()).pathname;
    await execPage.getByRole("button", { name: "Mark accepted" }).click();
    await expect(execPage.getByRole("button", { name: "Mark accepted" })).toHaveCount(0);
  });

  await test.step("10b: the admin converts it into an invoice, issues it and records the payment", async () => {
    await adminPage.goto(quotationUrl);
    await adminPage.getByRole("button", { name: "Convert to invoice" }).click();
    await adminPage.getByRole("alertdialog").getByRole("button", { name: "Create draft invoice" }).click();
    await adminPage.waitForURL(/\/invoices\/[^/]+$/);
    await adminPage.getByRole("button", { name: "Issue invoice" }).first().click();
    await adminPage.getByRole("dialog").getByRole("button", { name: /^Issue (invoice|as plain invoice)$/ }).click();
    await expect(adminPage.getByText(/INV\/\d{4}-\d{2}\/\d{4}/).first()).toBeVisible();
    await adminPage.getByRole("button", { name: "Record payment" }).first().click();
    await adminPage.getByRole("dialog").getByRole("button", { name: "Record payment" }).click();
    await expect(adminPage.getByRole("dialog")).toHaveCount(0);
    await expect(adminPage.getByRole("button", { name: "Record payment" })).toHaveCount(0); // fully paid
  });

  await test.step("11: the dashboard reflects the revenue and the conversion", async () => {
    await adminPage.goto("/overview");
    // KPI tiles render their label as the first paragraph; the tile is that paragraph's parent.
    const kpi = (label: string) => adminPage.getByText(label, { exact: true }).first().locator("xpath=..");
    await expect(kpi("Revenue collected")).toContainText(/₹1\.\dL/);
    await expect(kpi("Deals won")).toContainText("₹1.5L");
    await expect(kpi("Conversion rate")).toContainText("100.0%");
    await expect(kpi("Active customers")).toContainText("1");
  });

  if (!process.env.E2E_KEEP_DATA) {
    await test.step("clean up: the admin deletes the test organisation (Data & privacy)", async () => {
      await adminPage.goto("/settings/data");
      await adminPage.getByRole("button", { name: "Delete organisation…" }).click();
      await adminPage.fill("#del-name", admin.org);
      await adminPage.fill("#del-password", admin.password);
      await adminPage.getByRole("button", { name: "Delete permanently" }).click();
      await adminPage.waitForURL(/\/login/, { timeout: 60_000 });
    });
  }
});
