const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE || undefined, headless: true });
  const base = process.env.MOBILE_TEST_URL || "http://127.0.0.1:4176";
  const activity = (id, name, scope, entryMode = "PERCENTAGE") => ({ id, name, scope, entryMode, description: "", roomTypes: [], weight: 1, sequence: id, predecessorId: null, vendorId: null, engineerId: null, scheduleActivityId: null, plannedStart: null, plannedFinish: null, verificationRequired: false, active: true });
  const data = { project: { id: 7, name: "Equinox" }, activities: [activity(1,"Main door fixing","UNIT"),activity(2,"Corridor flooring","FLOOR"),activity(3,"Wall painting","ROOM","STATUS")], locations: [
    {id:50,name:"Floor 1",scope:"FLOOR",floorId:50,path:"Tower A / Floor 1",tower:"Tower A"},
    {id:71,name:"101",scope:"UNIT",floorId:50,unitId:71,path:"Tower A / Floor 1 / 101",tower:"Tower A"},
    {id:72,name:"102",scope:"UNIT",floorId:50,unitId:72,path:"Tower A / Floor 1 / 102",tower:"Tower A"},
    {id:81,name:"Bedroom",scope:"ROOM",floorId:50,unitId:71,path:"Tower A / Floor 1 / 101 / Bedroom",tower:"Tower A",roomType:"Bedroom"},
    {id:82,name:"Kitchen",scope:"ROOM",floorId:50,unitId:71,path:"Tower A / Floor 1 / 101 / Kitchen",tower:"Tower A",roomType:"Kitchen"}
  ],progress:[],vendors:[],engineers:[],schedule:[],fullAccess:true };
  data.activities[2].roomNames = ["Bedroom","Kitchen"];
  data.locations.push({id:83,name:"Balcony",scope:"ROOM",floorId:50,unitId:71,path:"Tower A / Floor 1 / 101 / Balcony",tower:"Tower A",roomType:"Balcony"});
  try {
    const page = await browser.newPage({ viewport:{width:1440,height:900} });
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    await page.addInitScript(()=>{localStorage.setItem("token","test");localStorage.setItem("user",JSON.stringify({id:1,username:"test",roles:["Admin"],permissions:[]}));});
    await page.route("**/api/**",async route=>{
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/finishing/7") return route.fulfill({json:data});
      if (path === "/api/finishing/7/activities/1/targets/71/schedule/history") return route.fulfill({json:[{id:1,before:{plannedFinish:null},after:{plannedFinish:"2026-12-20"},actorName:"Test Engineer",createdAt:"2026-12-19T10:00:00Z"}]});
      if (/^\/api\/finishing\/7\/activities\/1\/targets\/(71|72)\/schedule$/.test(path) && route.request().method()==="PUT") {
        const body=route.request().postDataJSON();assert.equal(body.plannedFinish,"2026-12-20");assert.equal(body.revision,0);
        const targetId=Number(path.split("/").at(-2));assert.equal(body.achievedFinish,undefined);
        const record={...body,activityId:1,targetId,revision:1};(data.targetSchedule??=[]).push(record);return route.fulfill({json:record});
      }
      if (path.startsWith("/api/finishing/7/reports/")) return route.fulfill({body:"report",contentType:"application/octet-stream"});
      if (/^\/api\/finishing\/7\/activities\/1\/targets\/(71|72)$/.test(path) && route.request().method()==="PUT") {
        const body = route.request().postDataJSON();
        assert.equal(body.percent,60); assert.equal(body.revision,0);
        const p = {...body,activityId:1,targetId:Number(path.split("/").pop()),revision:1,updatedByName:"Test Engineer",updatedAt:"2026-12-19T10:00:00Z"};
        data.progress.push(p); return route.fulfill({json:p});
      }
      if (path === "/api/finishing/7/activities" && route.request().method()==="POST") {
        const body=route.request().postDataJSON(); assert.equal(body.name,"Bathroom fittings");assert.equal(body.scope,"ROOM");
        assert.equal(body.entryMode,"STATUS");
        assert.deepEqual(body.roomNames,["Bedroom"]);
        data.activities.push({...body,id:4});return route.fulfill({json:{...body,id:4}});
      }
      if (/^\/api\/finishing\/7\/activities\/3\/targets\/(81|82)$/.test(path) && route.request().method()==="PUT") {
        const body=route.request().postDataJSON();assert.equal(body.percent,50);assert.equal(body.status,"IN_PROGRESS");
        const p={...body,activityId:3,targetId:Number(path.split("/").pop()),revision:1,updatedByName:"Test Engineer",updatedAt:"2026-12-19T10:00:00Z"};
        data.progress.push(p);return route.fulfill({json:p});
      }
      if (path === "/api/finishing/7/activities/1" && route.request().method()==="DELETE") {
        const deletedProgress = data.progress.filter(p => p.activityId === 1).length;
        data.activities = data.activities.filter(a => a.id !== 1);
        data.progress = data.progress.filter(p => p.activityId !== 1);
        return route.fulfill({json:{id:1,status:"DELETED",deletedProgress,deletedHistory:deletedProgress}});
      }
      if (path.endsWith("/history")) return route.fulfill({json:[]});
      if (path === "/api/eps") return route.fulfill({json:[{id:7,name:"Equinox",type:"PROJECT"}]});
      return route.fulfill({json:[]});
    });
    await page.goto(base+"/dashboard/projects/7/finishing");
    await page.waitForURL("**/planning?view=finishing");
    await page.getByRole("button",{name:"Finishing Tracker",exact:true}).waitFor();
    await page.getByRole("button",{name:"Progress",exact:true}).click();
    await page.getByRole("button",{name:/Columns 3\/3/}).click();
    await page.getByLabel("Wall painting",{exact:true}).uncheck();
    assert.equal(await page.getByRole("columnheader",{name:/Wall painting/}).count(),0);
    await page.getByRole("button",{name:"Show all",exact:true}).click();
    await page.getByRole("button",{name:"Close column menu"}).click();
    await page.getByRole("columnheader",{name:/Wall painting/}).waitFor();
    const first = page.getByRole("button",{name:/101, Main door fixing/});
    await first.click();
    await first.press("6");
    await page.getByRole("textbox",{name:"Progress percentage"}).fill("60");
    await page.getByRole("textbox",{name:"Progress percentage"}).press("Enter");
    await first.click();
    await first.press("Shift+ArrowDown");
    await page.getByRole("button",{name:"Fill down",exact:true}).click();
    await page.getByText("2 unsaved changes",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Undo",exact:true}).click();
    await page.getByText("1 unsaved change",{exact:true}).waitFor();
    await page.getByLabel("Percentage for selected cells").fill("60");
    await page.getByLabel("Percentage for selected cells").press("Control+Enter");
    await page.getByText("2 unsaved changes",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Undo",exact:true}).click();
    await first.click();
    // Exercise the native clipboard event with an Excel-style multi-row selection.
    await first.evaluate(el => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "60%\r\n60%");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await page.getByText("2 unsaved changes",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Save changes",exact:true}).click();
    await page.getByText("2 changes saved.",{exact:true}).waitFor();
    await page.getByRole("button",{name:/101, Main door fixing, In progress, 60%/}).waitFor();
    await page.getByRole("button",{name:/102, Main door fixing, In progress, 60%/}).waitFor();
    await first.dblclick();
    await page.getByRole("dialog",{name:"Main door fixing"}).waitFor();
    await page.getByRole("button",{name:"Close",exact:true}).last().click();
    await page.getByRole("button",{name:/Floor 1, Corridor flooring, Not started/}).waitFor();
    assert.equal(await page.getByRole("row").filter({hasText:"Balcony"}).count(),0);
    assert.equal(await page.getByRole("button",{name:/Bedroom, Main door fixing/}).count(),0);
    await page.getByRole("button",{name:/Bedroom, Wall painting/}).waitFor();
    const unitRow = page.getByRole("row").filter({has:page.getByRole("button",{name:/101, Main door fixing/})});
    assert.equal(await unitRow.locator('.ft-room-entry[title="Bedroom"]').count(),1);
    assert.equal(await unitRow.locator('.ft-room-entry[title="Kitchen"]').count(),1);
    assert.equal(await unitRow.locator('.ft-room-entry[title="Balcony"]').count(),0);
    assert.equal(await page.locator(".ft-row-room").count(),0);
    await page.getByLabel(/Set status: .*Bedroom, Wall painting/).selectOption("50");
    const bedroom=page.getByRole("button",{name:/Bedroom, Wall painting/});
    await bedroom.click();
    await bedroom.press("Shift+ArrowDown");
    await page.getByLabel("Apply status to selected cells").selectOption("50");
    await page.getByText("2 unsaved changes",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Save changes",exact:true}).click();
    await page.getByRole("button",{name:/Bedroom, Wall painting, WIP, 50%/}).waitFor();
    assert.equal(await page.getByRole("button",{name:/101, Wall painting, (?:Not started|WIP|In progress|Completed),/}).count(),0);
    await page.getByRole("button",{name:"Configuration",exact:true}).click();
    await page.getByRole("button",{name:"Add activity",exact:true}).click();
    await page.getByLabel("Activity name",{exact:true}).fill("Bathroom fittings");
    await page.getByLabel(/^Tracking level/).selectOption("ROOM");
    await page.getByLabel("Progress entry mode").selectOption("STATUS");
    await page.getByRole("button",{name:"Save activity"}).click();
    await page.getByText("Select at least one applicable room.").waitFor();
    await page.getByLabel("Bedroom",{exact:true}).check();
    await page.getByRole("button",{name:"Save activity"}).click();
    await page.getByText("Bathroom fittings",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Analysis",exact:true}).click();
    await page.getByRole("heading",{name:"By vendor"}).waitFor();
    await page.getByRole("button",{name:"Dashboard",exact:true}).last().click();
    await page.getByRole("heading",{name:"Finishing progress dashboard"}).waitFor();
    await page.getByRole("heading",{name:"Floor-by-tower progress"}).waitFor();
    await page.getByRole("button",{name:"Wall painting",exact:true}).click();
    await page.getByRole("button",{name:"Clear activity"}).click();
    if(process.env.FINISHING_DASHBOARD_SCREENSHOT) await page.screenshot({path:process.env.FINISHING_DASHBOARD_SCREENSHOT});
    const download=page.waitForEvent("download");await page.getByRole("button",{name:"Excel",exact:true}).click();assert.match((await download).suggestedFilename(),/\.xlsx$/);
    await page.getByRole("button",{name:"Schedule",exact:true}).click();
    await page.getByRole("button",{name:"Collapse all",exact:true}).click();
    const parent=page.getByRole("button",{name:"Select Planned completion: Tower A / Floor 1, Main door fixing",exact:true});
    await parent.click();
    await page.locator('[data-date-cell="0:0"]').evaluate(el=>{const data=new DataTransfer();data.setData("text/plain","20-12-2026");el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true}));});
    await page.getByRole("button",{name:"Expand all",exact:true}).click();
    assert.equal(await page.getByLabel("Planned completion: Tower A / Floor 1 / 101, Main door fixing",{exact:true}).inputValue(),"2026-12-20");
    assert.equal(await page.getByLabel("Planned completion: Tower A / Floor 1 / 102, Main door fixing",{exact:true}).inputValue(),"2026-12-20");
    await page.getByRole("button",{name:"Select Planned completion: Tower A / Floor 1 / 101, Main door fixing",exact:true}).click();
    const copied=await page.locator('[data-date-cell="1:0"]').evaluate(el=>{const data=new DataTransfer();el.dispatchEvent(new ClipboardEvent("copy",{clipboardData:data,bubbles:true,cancelable:true}));return data.getData("text/plain");});
    assert.equal(copied,"20-12-2026");
    await page.getByLabel("Planned completion: Tower A / Floor 1 / 101, Wall painting",{exact:true}).fill("2026-12-25");
    assert.equal(await page.getByLabel("Planned completion: Tower A / Floor 1 / 101 / Bedroom, Wall painting",{exact:true}).inputValue(),"2026-12-25");
    assert.equal(await page.getByLabel("Planned completion: Tower A / Floor 1 / 101 / Kitchen, Wall painting",{exact:true}).inputValue(),"2026-12-25");
    assert.equal(await page.getByLabel("Planned completion: Tower A / Floor 1 / 101 / Balcony, Wall painting",{exact:true}).count(),0);
    await page.getByRole("button",{name:"Undo",exact:true}).click();
    assert.equal(await page.getByLabel("Achieved completion: Tower A / Floor 1 / 101, Main door fixing",{exact:true}).count(),0);
    await page.getByRole("button",{name:"Select Planned completion: Tower A / Floor 1 / 101, Main door fixing",exact:true}).click();
    await page.locator('[data-date-cell="1:0"]').press("Shift+ArrowDown");
    await page.getByLabel("Date for selected cells").fill("2026-12-20");
    await page.getByLabel("Date for selected cells").press("Control+Enter");
    page.once("dialog",d=>d.dismiss());
    await page.getByRole("button",{name:"Dashboard",exact:true}).last().click();
    await page.getByRole("heading",{name:"Location completion schedule"}).waitFor();
    await page.getByRole("button",{name:"Save dates"}).click();
    await page.getByText("2 dates saved; 0 failed.").waitFor();
    assert.equal(data.targetSchedule.length,2);
    await page.getByRole("button",{name:"Date history: Tower A / Floor 1 / 101, Main door fixing",exact:true}).click();
    await page.getByRole("dialog",{name:"Schedule date history"}).getByText("Test Engineer").waitFor();
    await page.getByRole("button",{name:"Close history"}).click();
    if(process.env.FINISHING_SCHEDULE_SCREENSHOT) await page.screenshot({path:process.env.FINISHING_SCHEDULE_SCREENSHOT});
    await page.getByRole("button",{name:"Progress",exact:true}).click();
    assert.equal(await page.getByRole("button",{name:/Kitchen, Bathroom fittings/}).count(),0);
    await page.getByRole("button",{name:/Bedroom, Bathroom fittings/}).waitFor();
    await page.getByRole("button",{name:"Full screen sheet"}).click();
    assert.equal(await page.locator(".ft-focus-mode").count(),1);
    await page.getByLabel(/Set status: .*101, Main door fixing/).selectOption("100");
    await page.getByText("1 unsaved change",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Undo",exact:true}).click();
    if(process.env.FINISHING_FULLSCREEN_SCREENSHOT) await page.screenshot({path:process.env.FINISHING_FULLSCREEN_SCREENSHOT});
    await page.getByRole("button",{name:"Exit full screen"}).click();
    if(process.env.FINISHING_SCREENSHOT) await page.screenshot({path:process.env.FINISHING_SCREENSHOT});
    await page.setViewportSize({width:390,height:844});
    await page.goto(base+"/m/projects/7/finishing");
    await page.getByRole("button",{name:"Progress",exact:true}).click();
    await page.getByRole("button",{name:/101, Main door fixing, In progress, 60%/}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    if(process.env.FINISHING_MOBILE_SCREENSHOT) await page.screenshot({path:process.env.FINISHING_MOBILE_SCREENSHOT});
    await page.setViewportSize({width:1440,height:900});
    await page.goto(base+"/dashboard/projects/7/finishing");
    await page.getByRole("button",{name:"Configuration",exact:true}).click();
    await page.getByRole("button",{name:"Delete Main door fixing",exact:true}).click();
    await page.getByRole("dialog",{name:"Delete finishing activity"}).getByText("2 recorded location entries will be removed.").waitFor();
    await page.getByRole("button",{name:"Cancel",exact:true}).click();
    assert.equal(data.progress.filter(p=>p.activityId===1).length,2);
    await page.getByRole("button",{name:"Delete Main door fixing",exact:true}).click();
    await page.getByRole("button",{name:"Delete permanently",exact:true}).click();
    await page.getByText("Deleted Main door fixing: 2 progress records and 2 history entries removed.",{exact:true}).waitFor();
    assert.equal(data.progress.filter(p=>p.activityId===1).length,0);
    await page.getByRole("button",{name:"Progress",exact:true}).click();
    await page.getByRole("columnheader",{name:/Wall painting/}).waitFor();
    assert.equal(await page.getByRole("columnheader",{name:/Main door fixing/}).count(),0);
    assert.deepEqual(errors,[]);
    console.log("Finishing desktop and mobile workflow checks passed.");
  } finally { await browser.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
