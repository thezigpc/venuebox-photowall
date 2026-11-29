// The venue's business hours (box 0.35, SDK 0.24.0): uploads close N minutes after closing
// and the TVs say "Thanks for tonight", each a staff setting. When the box doesn't know the
// hours, nothing changes.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AdminState, PublicConfig, Wall } from "@photowall/shared";
import { fakeCore, makePhoto, startApp, TOKEN, type FakeCore, type TestApp } from "./helpers.js";

const STAFF = { "x-bargames-via": "1", "x-bargames-staff": "1" };
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const at = (iso: string) => Date.parse(iso);

/** Open 18:00 to 23:00 (UTC) every day. */
const day = { open: "18:00", close: "23:00" };
const HOURS = { sun: day, mon: day, tue: day, wed: day, thu: day, fri: day, sat: day };

describe("with business hours set", () => {
  let core: FakeCore;
  let t: TestApp;
  let token: string;
  before(async () => {
    core = await fakeCore({ timezone: "UTC", hours: HOURS, hoursSupported: true });
    t = await startApp({ coreUrl: core.url, token: TOKEN });
    token = (await json<{ token: string }>(t.send("POST", "/api/admin/trusted", null, undefined, STAFF))).token;
  });
  after(async () => {
    await t.stop();
    await core.close();
  });
  beforeEach(async () => {
    t.wall.limiter.clear();
    await t.send("PUT", "/api/admin/settings", { hoursCloseUploads: true, hoursThanksSlide: true, hoursGraceMinutes: 30 }, token);
  });

  const upload = async () => (await t.upload(await makePhoto(300, 300))).status;
  const config = () => json<PublicConfig>(t.get("/api/config"));
  const wall = () => json<Wall>(t.get("/api/wall"));

  test("open: everything as before; staff see the hours", async () => {
    t.clock.now = at("2026-11-14T20:00:00Z");
    assert.equal(await upload(), 200);
    assert.equal((await config()).closed, null);
    assert.equal((await wall()).closed, null);
    const s = await json<AdminState>(t.get("/api/admin/state", token));
    assert.equal(s.hours?.known, true);
    assert.equal(s.hours?.open, true);
    assert.match(s.hours?.closesAt ?? "", /^2026-11-14T23:00/);
  });

  test("within the minutes after closing: still open", async () => {
    t.clock.now = at("2026-11-14T23:20:00Z");
    assert.equal(await upload(), 200);
    assert.equal((await wall()).closed, null);
  });

  test("after that: uploads close, the TVs thank everyone, and both say when it reopens", async () => {
    t.clock.now = at("2026-11-14T23:31:00Z");
    const r = await t.upload(await makePhoto(300, 300));
    assert.equal(r.status, 423);
    assert.equal((await json<{ code: string }>(r)).code, "closed");
    assert.match((await config()).closed?.opensAt ?? "", /^2026-11-15T18:00/);
    const w = await wall();
    assert.match(w.closed?.opensAt ?? "", /^2026-11-15T18:00/);
    // Staff still see everything; approved photos are still listed (the TV just doesn't show them).
    assert.equal((await t.get("/api/admin/moderation", token)).status, 200);
  });

  test("reopens at opening time", async () => {
    t.clock.now = at("2026-11-15T18:00:00Z");
    assert.equal(await upload(), 200);
    assert.equal((await wall()).closed, null);
  });

  test("each part is a staff setting", async () => {
    t.clock.now = at("2026-11-15T02:00:00Z");
    await t.send("PUT", "/api/admin/settings", { hoursCloseUploads: false }, token);
    assert.equal(await upload(), 200);
    assert.equal((await config()).closed, null);
    assert.notEqual((await wall()).closed, null);
    await t.send("PUT", "/api/admin/settings", { hoursCloseUploads: true, hoursThanksSlide: false }, token);
    assert.equal(await upload(), 423);
    assert.equal((await wall()).closed, null);
  });

  test("no minutes after closing: closed right at closing time", async () => {
    await t.send("PUT", "/api/admin/settings", { hoursGraceMinutes: 0 }, token);
    t.clock.now = at("2026-11-15T23:00:00Z");
    assert.equal(await upload(), 423);
    assert.equal((await t.send("PUT", "/api/admin/settings", { hoursGraceMinutes: 241 }, token)).status, 400);
  });
});

describe("hours not known", () => {
  test("the venue hasn't set hours: nothing changes at 3 AM", async () => {
    const core = await fakeCore({ timezone: "UTC", hoursSupported: true });
    const t = await startApp({ coreUrl: core.url, token: TOKEN });
    try {
      t.clock.now = at("2026-11-15T03:00:00Z");
      assert.equal((await t.upload(await makePhoto(300, 300))).status, 200);
      assert.equal((await json<PublicConfig>(t.get("/api/config"))).closed, null);
      assert.equal((await json<Wall>(t.get("/api/wall"))).closed, null);
      const token = (await json<{ token: string }>(t.send("POST", "/api/admin/trusted", null, undefined, STAFF))).token;
      const s = await json<AdminState>(t.get("/api/admin/state", token));
      assert.deepEqual([s.hours?.known, s.hours?.why], [false, "not-set"]);
    } finally {
      await t.stop();
      await core.close();
    }
  });

  test("standalone: no hours at all", async () => {
    const t = await startApp();
    try {
      t.clock.now = at("2026-11-15T03:00:00Z");
      assert.equal((await t.upload(await makePhoto(300, 300))).status, 200);
      assert.equal((await json<Wall>(t.get("/api/wall"))).closed, null);
      const token = await t.login();
      assert.equal((await json<AdminState>(t.get("/api/admin/state", token))).hours, null);
    } finally {
      await t.stop();
    }
  });
});
