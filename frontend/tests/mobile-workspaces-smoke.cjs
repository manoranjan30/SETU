// Run against a SETU frontend preview. Playwright can be provided by NODE_PATH.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function main() {
  const base = process.env.MOBILE_TEST_URL || "http://127.0.0.1:4176";
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(12_000);
    const errors = [];
    const writes = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("token", "preview-test-token");
      localStorage.setItem("user", JSON.stringify({ id: 1, username: "test", roles: ["Admin"], permissions: [] }));
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "POST") writes.push([url.pathname, request.postDataJSON()]);
      const fixtures = {
        "/api/eps": [{ id: 7, name: "Test Project", type: "PROJECT", parentId: null }],
        "/api/planning/7/versions": [{ id: 3, name: "Revised" }],
        "/api/projects/7/wbs/activities": [{ id: 5, activityCode: "A001", activityName: "Base concrete", startDatePlanned: "2026-12-17" }],
        "/api/planning/versions/3/activities": [{ id: 55, activity: { id: 5, activityCode: "A001", activityName: "Revised concrete" }, startDate: "2026-12-20" }],
        "/api/workdoc/7/work-orders": [{ id: 3, woNumber: "WO-010", vendor: { name: "Concrete vendor" } }],
        "/api/workdoc/work-orders/3": { id: 3, woNumber: "WO-010", items: [{ id: 19, description: "Slab work" }] },
        "/api/planning/7/wo-mapper/mappings": [],
        "/api/micro-schedules/project/7": [{ id: 4, name: "Weekly plan", status: "ACTIVE" }],
        "/api/micro-schedules/4/activities": [{ id: 10, name: "Floor pour" }],
        "/api/execution/7/approvals/pending": { data: [{ id: 16, activity: { activityName: "Concrete pour" }, date: "2026-12-17" }], total: 1 },
        "/api/eps/7/tree": [{ id: 7, type: "PROJECT", label: "Project", children: [{ id: 99, type: "FLOOR", label: "Floor One" }] }],
        "/api/planning/7/execution-ready": [{ id: 5, activityName: "Concrete", plans: [{ planId: 9, boqItemId: 2, plannedQuantity: 15, consumedQty: 5, description: "Slab" }] }],
        "/api/execution/breakdown/5/99": { vendorBreakdown: [] },
        "/api/design/7/register": [{ id: 4, drawingNumber: "ST-001", title: "Structural drawing" }],
        "/api/design/7/register/4/revisions": [{ id: 8, revisionNumber: "B", fileType: "PDF" }],
        "/api/ehs/7/machinery": [{ id: 1, equipmentName: "Tower crane", expiryDate: "2026-10-01", complianceStatus: "Expired" }],
      };
      await route.fulfill({ json: fixtures[url.pathname] ?? [] });
    });
    const visible = (locator) => locator.waitFor({ state: "visible" });
    await page.goto(`${base}/m/projects/7`);
    await visible(page.getByRole("heading", { name: "Test Project" }));
    for (const module of ["Quality", "EHS", "Progress", "Planning", "Design"]) {
      await visible(page.getByRole("link", { name: new RegExp(`^${module} `) }).first());
    }
    await page.getByRole("link", { name: /Planning Schedule/ }).click();
    for (const menu of ["Schedule", "Work Order Linker", "Look-Ahead Workbench", "Issue Tracker", "Task Manager", "Follow-up Register", "Site Journal", "Progress Approvals"]) {
      await visible(page.getByRole("link", { name: new RegExp(`^${menu} `) }).first());
    }
    await page.getByRole("link", { name: "Schedule Base schedule and revisions" }).click();
    await visible(page.getByText("A001 · Base concrete"));
    await page.getByLabel("Schedule version").selectOption("3");
    await visible(page.getByText("A001 · Revised concrete"));
    await visible(page.getByText("20-12-2026", { exact: false }));

    await page.goto(`${base}/m/projects/7/planning/work-orders`);
    await page.getByRole("button", { name: /^WO-010/ }).click();
    await page.getByRole("button", { name: "Link to schedule" }).click();
    await page.getByLabel("Schedule activity").selectOption("5");
    await page.getByRole("button", { name: "Save link", exact: true }).click();
    await visible(page.getByText("Schedule link saved."));
    assert.deepEqual(writes.find(([path]) => path.endsWith("/distribute-wo"))[1], {
      workOrderItemId: 19, activityId: 5, quantity: -1, mappingType: "DIRECT",
    });

    await page.goto(`${base}/m/projects/7/planning/micro`);
    await page.getByLabel("Look-ahead plan").selectOption("4");
    await page.getByRole("button", { name: "Daily logs", exact: true }).click();
    await page.getByRole("button", { name: "Add daily log" }).click();
    await page.getByLabel("Quantity completed").fill("3");
    await page.getByRole("button", { name: "Save daily log" }).click();
    await visible(page.getByRole("button", { name: "Daily logs", exact: true }));
    const log = writes.find(([path]) => path === "/api/micro-schedules/logs")[1];
    assert.equal(log.microActivityId, 10);
    assert.equal(log.qtyDone, 3);

    await page.goto(`${base}/m/projects/7/progress/approvals`);
    await page.getByRole("checkbox", { name: "Select entry" }).check();
    await page.getByRole("button", { name: "Approve selected" }).click();
    await visible(page.getByText("Progress approved."));
    assert.deepEqual(writes.find(([path]) => path.endsWith("/approve"))[1], { logIds: [16] });

    await page.goto(`${base}/m/projects/7/progress/entry`);
    await page.getByLabel("Location").selectOption("99");
    await page.getByLabel("Activity", { exact: true }).selectOption("5");
    await page.getByLabel("Quantity for Slab").fill("2");
    await page.getByRole("button", { name: "Submit progress" }).click();
    await visible(page.getByText("Progress submitted."));
    const measurement = writes.find(([path]) => path.endsWith("/measurements"))[1].entries[0];
    assert.equal(measurement.planId, 9);
    assert.equal(measurement.wbsNodeId, 99);
    assert.equal(measurement.executedQty, 2);

    await page.goto(`${base}/m/projects/7/design/drawings`);
    await page.getByRole("button", { name: /^ST-001/ }).click();
    await visible(page.getByText("Revision B"));
    await visible(page.getByRole("button", { name: "Preview PDF" }));

    await page.goto(`${base}/m/projects/7/ehs/registers`);
    await page.getByLabel("Register", { exact: true }).selectOption("machinery");
    await visible(page.getByText("Tower crane"));
    await visible(page.getByText("Expired", { exact: true }));
    await visible(page.getByText("01-10-2026", { exact: true }));
    await page.getByRole("button", { name: "Add entry" }).click();
    await page.getByLabel("Equipment name").fill("Concrete bucket");
    await page.getByLabel("ID number").fill("CB-04");
    await page.getByLabel("Location", { exact: true }).fill("Block 4");
    await page.getByLabel("Expiry date not applicable").check();
    await page.getByRole("button", { name: "Save entry" }).click();
    await visible(page.getByText("Register entry saved."));
    assert.equal(writes.find(([path]) => path.endsWith("/machinery"))[1].expiryDateNotApplicable, true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.deepEqual(errors, []);
    const restricted = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
    await restricted.addInitScript(() => {
      localStorage.setItem("token", "preview-test-token");
      localStorage.setItem("user", JSON.stringify({ id: 2, roles: [], permissions: ["WBS.ACTIVITY.READ"] }));
    });
    await restricted.route("**/api/**", (route) => route.fulfill({ json: [] }));
    await restricted.goto(`${base}/m/projects/7/planning`);
    await visible(restricted.getByRole("link", { name: /^Schedule / }));
    assert.equal(await restricted.getByRole("link", { name: /^Work Order Linker / }).count(), 0);
    await restricted.goto(`${base}/m/projects/7/design/drawings`);
    await visible(restricted.getByText("You do not have permission to open this workflow."));
    assert.equal(await restricted.evaluate(() => document.documentElement.scrollWidth), 360);
    console.log("Mobile menu, online workflow and viewport smoke checks passed.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
