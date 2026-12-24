// The TV page as a native scene (a Roku draws it; SDK 0.35/0.36). Only approved photos, ever.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import sharp from "sharp";
import { checkScene, type SceneDocument, type SceneImage, type SceneText } from "@bargames/sdk";
import { fakeCore, makePhoto, startApp, TOKEN, type FakeCore, type TestApp } from "./helpers.js";

const STAFF = { "x-bargames-via": "1", "x-bargames-staff": "1" };
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;

async function scene(t: TestApp): Promise<SceneDocument> {
  const r = await t.get("/tv.json");
  assert.equal(r.status, 200);
  const doc = (await r.json()) as SceneDocument;
  const check = checkScene(doc);
  assert.deepEqual(check.errors, [], "a valid scene");
  assert.deepEqual(check.warnings, [], "no warnings (emoji, sizes)");
  return doc;
}

const texts = (doc: SceneDocument) => doc.slides.flatMap((s) => s.items).filter((i): i is SceneText => i.type === "text").map((i) => i.text);

async function send(t: TestApp, caption?: string, name?: string): Promise<string> {
  const r = await t.upload(await makePhoto(1200, 900), { caption, name });
  return ((await r.json()) as { id: string }).id;
}

async function tvReady(t: TestApp, id: string) {
  for (let i = 0; i < 100 && !t.wall.store.get(id)?.tvReady; i++) await wait(30);
  assert.ok(t.wall.store.get(id)?.tvReady, "TV picture made");
}

describe("scene, standalone", () => {
  let t: TestApp;
  let token: string;
  before(async () => {
    t = await startApp();
    token = await t.login();
  });
  after(() => t.stop());
  beforeEach(async () => {
    await t.send("POST", "/api/admin/clear", { confirm: "clear" }, token);
    t.wall.limiter.clear();
  });

  const approve = async (id: string, pin = false) => {
    assert.equal((await t.send("POST", `/api/admin/photos/${id}/approve`, { pin }, token)).status, 200);
    await tvReady(t, id);
  };

  test("an empty wall: one 'Be the first' slide", async () => {
    const doc = await scene(t);
    assert.deepEqual(doc.slides.map((s) => s.id), ["empty"]);
    assert.ok(texts(doc).includes("Be the first on the wall!"));
    assert.equal(doc.offline?.maxAge, 300, "a short offline window (moderation)");
    assert.ok(doc.captions && doc.captions.w >= 600 && doc.captions.h >= 80);
  });

  test("only approved photos; a waiting one is nowhere in the scene and has no TV picture", async () => {
    const waiting = await send(t, "Waiting one");
    const ok = await send(t, "Cheers 🎉", "Ana");
    await approve(ok);
    const doc = await scene(t);
    const raw = JSON.stringify(doc);
    assert.ok(!raw.includes(waiting), "the waiting photo's id isn't in the scene");
    assert.ok(!texts(doc).includes("Waiting one"));
    assert.deepEqual(doc.slides.map((s) => s.id), [`p-${ok}`]);
    // Emoji out (a Roku can't draw them); the name as given.
    assert.ok(texts(doc).includes("Cheers"));
    assert.ok(texts(doc).includes("- Ana"));
    // The waiting photo has no TV picture, and the route refuses it either way.
    assert.equal(t.wall.store.get(waiting)?.tvReady, false);
    assert.ok(!existsSync(path.join(t.wall.store.photosDir, `${waiting}_tv.jpg`)));
    assert.equal((await t.get(`/scene/${waiting}.jpg`)).status, 404);
  });

  test("the TV picture: 1920x1080 JPEG, under 1 MB, no metadata", async () => {
    const id = await send(t);
    await approve(id);
    const img = (await scene(t)).slides[0].items[0] as SceneImage;
    assert.equal(img.url, `scene/${id}.jpg`);
    assert.equal(img.required, true);
    const r = await t.get(`/scene/${id}.jpg`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/jpeg");
    const buf = Buffer.from(await r.arrayBuffer());
    assert.ok(buf.length < 1_000_000, `${buf.length} bytes`);
    const meta = await sharp(buf).metadata();
    assert.deepEqual([meta.width, meta.height, meta.exif], [1920, 1080, undefined]);
    // It counts toward the storage cap.
    const p = t.wall.store.get(id)!;
    assert.ok(p.bytes > buf.length);
  });

  test("a new photo jumps the queue for 10 minutes; pinned ones come round more often", async () => {
    const a = await send(t);
    await approve(a, true);
    t.clock.now += 11 * 60_000;
    const b = await send(t);
    await approve(b);
    let doc = await scene(t);
    const slide = (id: string) => doc.slides.find((s) => s.id === id);
    assert.equal(slide(`p-${b}`)?.next, true, "just approved: next");
    assert.equal(slide(`p-${a}`)?.next, undefined, "approved 11 minutes ago: in the rotation only");
    assert.equal(doc.slides.filter((s) => s.id?.startsWith(`p-${a}`)).length, 3, "pinned x3 (the default weight)");
    assert.equal(doc.slides[0].id, `p-${b}`, "newest first (older Roku apps read the first 60)");
    t.clock.now += 11 * 60_000;
    doc = await scene(t);
    assert.ok(doc.slides.every((s) => !s.next));
  });

  test("removing a photo takes it, and its TV picture, off at once", async () => {
    const id = await send(t);
    await approve(id);
    const file = path.join(t.wall.store.photosDir, `${id}_tv.jpg`);
    assert.ok(existsSync(file));
    await t.send("DELETE", `/api/admin/photos/${id}`, null, token);
    assert.ok(!existsSync(file));
    assert.equal((await t.get(`/scene/${id}.jpg`)).status, 404);
    assert.deepEqual((await scene(t)).slides.map((s) => s.id), ["empty"]);
  });

  test("captions and names follow the settings", async () => {
    const id = await send(t, "Hello", "Bo");
    await approve(id);
    await t.send("PUT", "/api/admin/settings", { showNames: false }, token);
    assert.ok(!texts(await scene(t)).some((x) => x.includes("Bo")));
    await t.send("PUT", "/api/admin/settings", { showNames: true, showCaptions: false }, token);
    const tx = texts(await scene(t));
    assert.ok(!tx.includes("Hello"));
    assert.ok(tx.includes("From Bo"));
    await t.send("PUT", "/api/admin/settings", { showCaptions: true }, token);
  });

  test("an unchanged scene answers 304", async () => {
    const r1 = await t.get("/tv.json");
    const etag = r1.headers.get("etag")!;
    assert.ok(etag);
    assert.equal((await t.get("/tv.json", undefined, { "if-none-match": etag })).status, 304);
    await send(t); // a waiting photo changes nothing on the TV
    assert.equal((await t.get("/tv.json", undefined, { "if-none-match": etag })).status, 304);
  });

  test("standalone has no venue address, so no QR card", async () => {
    const id = await send(t);
    await approve(id);
    assert.equal((await scene(t)).overlay, undefined);
  });
});

/** Open 18:00 to 23:00 (UTC) every day. */
const day = { open: "18:00", close: "23:00" };
const HOURS = { sun: day, mon: day, tue: day, wed: day, thu: day, fri: day, sat: day };

describe("scene, on a box", () => {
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

  test("the QR card points phones at the venue's address; paused hides it", async () => {
    t.clock.now = Date.parse("2026-11-14T20:00:00Z");
    const id = await send(t);
    assert.equal((await t.send("POST", `/api/admin/photos/${id}/approve`, {}, token)).status, 200);
    await tvReady(t, id);
    let doc = await scene(t);
    const qr = doc.overlay?.find((i): i is SceneImage => i.type === "image");
    assert.ok(qr?.url.startsWith("/__bargames/qr.png?d="), qr?.url);
    assert.match(decodeURIComponent(qr!.url), /play\.testbar\.example\/photowall/);
    assert.ok(doc.overlay?.some((i) => i.type === "text" && i.text === "Send your photo"));
    await t.send("PUT", "/api/admin/paused", { paused: true }, token);
    doc = await scene(t);
    assert.equal(doc.overlay, undefined);
    await t.send("PUT", "/api/admin/paused", { paused: false }, token);
  });

  test("after closing: one 'Thanks for tonight' slide that says when the wall is back", async () => {
    t.clock.now = Date.parse("2026-11-14T23:31:00Z");
    const doc = await scene(t);
    assert.deepEqual(doc.slides.map((s) => s.id), ["thanks"]);
    assert.ok(texts(doc).includes("Thanks for tonight!"));
    assert.ok(texts(doc).some((x) => x === "The photo wall is back tomorrow at 6:00 PM. See you then!"), texts(doc).join(" | "));
    assert.equal(doc.overlay, undefined);
  });
});
