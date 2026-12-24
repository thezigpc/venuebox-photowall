// The TV page as a native scene (SDK 0.35/0.36): JSON a Roku draws itself, since it has no
// browser. Same states as /tv: the approved photos in a loop, "Be the first" on an empty wall,
// "Thanks for tonight" after closing. Only approved photos with a TV picture are ever in it.
//
// Also on an older Roku app (scene level 1): it reads the first 60 slides (newest first here),
// ignores `next`, draws square corners and plain fills. All of that still reads right.

import { sceneOrder, type Photo, type Settings } from "@photowall/shared";
import { sceneQr, sceneText, type SceneDocument, type SceneItem, type SceneSlide } from "@bargames/sdk";

export const SCENE_SLIDES = 200;
/** A photo approved this recently jumps the queue on the TVs (once per TV). */
export const NEXT_WINDOW_MS = 10 * 60_000;
/** At most this many photos jump at once (a burst of approvals). */
const NEXT_MAX = 3;
/** Older photos rotate into a long wall's window this often. */
const WINDOW_MS = 15 * 60_000;
/**
 * A TV that can't reach the box keeps the scene this long. Short on purpose: a photo staff
 * remove can't stay up on a disconnected TV for longer than this.
 */
export const SCENE_OFFLINE_SECONDS = 300;

export interface SceneTheme {
  background: string;
  text: string;
  primary: string;
}

export interface SceneInput {
  /** Approved photos (others are ignored). */
  photos: readonly Photo[];
  settings: Settings;
  name: string;
  /** Closed for the night with the thanks slide on (business hours). */
  closed: { opensAt?: string } | null;
  /** Where phones send photos (the QR code), and its short form to print. None: no QR. */
  send?: { url: string; short: string };
  theme?: Partial<SceneTheme>;
  timezone?: string;
  now: number;
}

const DEFAULT_THEME: SceneTheme = { background: "#14121a", text: "#f4f1ea", primary: "#f0a35e" };
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function colours(t: Partial<SceneTheme> | undefined): SceneTheme {
  const pick = (v: string | undefined, d: string) => (v && HEX.test(v) ? v : d);
  return { background: pick(t?.background, DEFAULT_THEME.background), text: pick(t?.text, DEFAULT_THEME.text), primary: pick(t?.primary, DEFAULT_THEME.primary) };
}

/** "tomorrow at 6:00 PM" in the venue's zone (the scene is drawn as text, so the server says it). */
export function whenOpens(iso: string, tz: string | undefined, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "soon";
  const fmt = (o: Intl.DateTimeFormatOptions, d: number) => {
    try {
      return new Intl.DateTimeFormat("en-US", { ...o, ...(tz ? { timeZone: tz } : {}) }).format(d);
    } catch {
      return new Intl.DateTimeFormat("en-US", o).format(d);
    }
  };
  const day = (d: number) => Date.parse(fmt({ year: "numeric", month: "2-digit", day: "2-digit" }, d).replace(/(\d+)\/(\d+)\/(\d+)/, "$3-$1-$2"));
  const days = Math.round((day(t) - day(now)) / 86_400_000);
  const time = fmt({ hour: "numeric", minute: "2-digit" }, t);
  if (days <= 0) return `at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  return `${fmt({ weekday: "long" }, t)} at ${time}`;
}

/** The photo's slide: its TV picture, and the caption bar when there's a caption or a name. */
function photoSlide(p: Photo, copy: number, s: Settings, next: boolean): SceneSlide {
  const items: SceneItem[] = [{ type: "image", url: `scene/${p.id}.jpg`, x: 0, y: 0, w: 1920, h: 1080, fit: "fill", required: true }];
  const caption = s.showCaptions ? sceneText(p.caption) : "";
  const name = s.showNames ? sceneText(p.name) : "";
  if (caption || name) {
    // A blend on newer TVs; the plain top colour (still readable) on older ones.
    items.push({ type: "rect", x: 0, y: 820, w: 1920, h: 260, color: "#000000a0", colorTo: "#000000e6" });
    if (caption) {
      items.push({ type: "text", text: caption, x: 96, y: 858, w: 1160, size: 60, bold: true, lines: 2, color: "#ffffff" });
      if (name) items.push({ type: "text", text: `- ${name}`, x: 96, y: 1006, w: 1160, size: 40, color: "#ffffffdd" });
    } else {
      items.push({ type: "text", text: `From ${name}`, x: 96, y: 948, w: 1160, size: 56, bold: true, color: "#ffffff" });
    }
  }
  return { id: copy ? `p-${p.id}-${copy}` : `p-${p.id}`, seconds: s.slideSeconds, ...(next ? { next: true } : {}), items };
}

/** The corner card on every photo: QR code, "Send your photo" and the address. */
function sendCard(send: { url: string; short: string }): SceneItem[] {
  // An address has no spaces to wrap at, so it gets the card's whole width on its own row.
  return [
    { type: "rect", x: 1300, y: 790, w: 556, h: 230, color: "#000000c0", radius: 24 },
    sceneQr(send.url, { x: 1318, y: 808, size: 150 }),
    { type: "text", text: "Send your photo", x: 1490, y: 828, w: 350, size: 40, bold: true, lines: 2, color: "#ffffff" },
    { type: "text", text: sceneText(send.short), x: 1318, y: 972, w: 520, size: 28, color: "#ffffffcc" },
  ];
}

export function buildScene(o: SceneInput): SceneDocument {
  const c = colours(o.theme);
  const name = sceneText(o.name) || "Photo Wall";
  const doc = {
    v: 1 as const,
    refresh: 60,
    transition: "fade" as const,
    change: "fade" as const,
    background: "#000000",
    // Announcements and live captions go along the top, clear of the caption bar and the QR card.
    captions: { x: 160, y: 36, w: 1600, h: 120 },
    offline: { maxAge: SCENE_OFFLINE_SECONDS },
  };

  if (o.closed) {
    const back = o.closed.opensAt ? `The photo wall is back ${whenOpens(o.closed.opensAt, o.timezone, o.now)}. See you then!` : "See you next time!";
    return {
      ...doc,
      slides: [
        {
          id: "thanks",
          background: c.background,
          items: [
            { type: "text", text: name, x: 200, y: 330, w: 1520, size: 52, bold: true, color: c.primary },
            { type: "text", text: "Thanks for tonight!", x: 200, y: 410, w: 1520, size: 130, bold: true, lines: 2, color: c.text },
            { type: "text", text: back, x: 200, y: 600, w: 1520, size: 50, lines: 2, color: c.text },
          ],
        },
      ],
    };
  }

  const photos = o.photos.filter((p) => p.status === "approved" && p.tvReady);
  if (photos.length === 0) {
    const items: SceneItem[] = [
      { type: "text", text: name, x: 160, y: 300, w: 900, size: 46, bold: true, color: c.primary },
      { type: "text", text: o.settings.paused ? "The photo wall is taking a break" : "Be the first on the wall!", x: 160, y: 370, w: 900, size: 100, bold: true, lines: 3, color: c.text },
    ];
    if (!o.settings.paused && o.send) {
      items.push(
        { type: "text", text: "Scan the code with your phone camera and send us a photo. Staff check every photo before it shows.", x: 160, y: 720, w: 900, size: 40, lines: 3, color: c.text },
        { type: "rect", x: 1200, y: 200, w: 560, h: 560, color: "#ffffff", radius: 28 },
        sceneQr(o.send.url, { x: 1220, y: 220, size: 520 }),
        { type: "text", text: "Or go to", x: 1200, y: 790, w: 560, size: 34, align: "center", color: c.text },
        { type: "text", text: sceneText(o.send.short), x: 1200, y: 836, w: 560, size: 40, bold: true, lines: 2, align: "center", color: c.text },
      );
    }
    return { ...doc, slides: [{ id: "empty", background: c.background, items }] };
  }

  const byId = new Map(photos.map((p) => [p.id, p]));
  const order = sceneOrder(
    photos.map((p) => ({ id: p.id, pinned: p.pinned, approvedAt: p.approvedAt ?? p.createdAt })),
    o.settings.pinnedWeight,
    { maxSlides: SCENE_SLIDES, window: Math.floor(o.now / WINDOW_MS) },
  );
  // The newest few approvals jump the queue (a TV shows each once, right after the slide on screen).
  const fresh = new Set(
    photos
      .filter((p) => p.approvedAt && o.now - Date.parse(p.approvedAt) < NEXT_WINDOW_MS)
      .sort((a, b) => (b.approvedAt ?? "").localeCompare(a.approvedAt ?? ""))
      .slice(0, NEXT_MAX)
      .map((p) => p.id),
  );
  const slides = order.map(({ id, copy }) => photoSlide(byId.get(id)!, copy, o.settings, copy === 0 && fresh.has(id)));
  const overlay = !o.settings.paused && o.send ? sendCard(o.send) : undefined;
  return { ...doc, ...(overlay ? { overlay } : {}), slides };
}
