import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain browser module with no type declarations.
import { platform, computer, STEPS, SHORTCUTS, BACK_TAP, HOTKEY, GLYPHS } from "../public/guide.js";

const UA = {
  iphone26: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  iphone18: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  chromeIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1",
  inApp: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0.0",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  windowsEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
  firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0",
};
const labels = (ua: string, touch = 0) => STEPS[platform(ua, touch)].map((s: { label: string }) => s.label);

// Intent (frictionless setup): each browser sees only its own steps, one tap each, in the order the system shows them.
describe("install guide", () => {
  it("walks Safari 26 on iPhone through Share, View More, Add to Home Screen and Add", () => {
    expect(labels(UA.iphone26)).toEqual(["Share", "View More", "Add to Home Screen", "Add"]);
  });
  it("skips View More before Safari 26", () => {
    expect(labels(UA.iphone18)).toEqual(["Share", "Add to Home Screen", "Add"]);
  });
  it("treats an iPad, which reports a Mac, as iOS by its touch support", () => {
    expect(platform(UA.ipad, 5)).toBe("ios-safari");
    expect(platform(UA.ipad, 0)).toBe("mac-safari");
  });
  it("sends an app's built-in browser to Safari first", () => {
    expect(labels(UA.inApp)).toEqual(["Open in Safari"]);
    expect(platform(UA.chromeIos)).toBe("ios-browser");
  });
  it("gives Mac Safari Add to Dock, and Chrome, Edge and Firefox no menu steps", () => {
    expect(labels(UA.macSafari)).toEqual(["File", "Add to Dock…", "Add"]);
    for (const ua of [UA.macChrome, UA.windowsEdge, UA.firefox]) expect(platform(ua)).toBe("desktop");
    expect(labels(UA.android)).toEqual(["⋮", "Add to Home screen", "Install"]);
  });
  it("draws every glyph a step names", () => {
    const named = [...Object.values(STEPS).flat(), ...BACK_TAP, ...Object.values(HOTKEY).flat()].map((s: { glyph: string | null }) => s.glyph).filter(Boolean);
    for (const g of named) expect(GLYPHS).toHaveProperty(g);
  });
});

// Intent (nothing lost from the old guide): a set-up Windows PC or Mac still learns its open-jot hotkey.
describe("hotkey guide", () => {
  it("gives Windows its shortcut key and a Mac its Shortcuts hotkey, and no one else a guide", () => {
    expect(HOTKEY[computer(UA.windowsEdge)!].at(-2).note).toContain("ctrl+alt+j");
    expect(HOTKEY[computer(UA.macChrome)!].at(-1).note).toContain("ctrl+option+j");
    expect(computer(UA.macSafari)).toBe("mac");
    for (const [ua, touch] of [[UA.ipad, 5], [UA.android, 0], [UA.iphone26, 0], ["Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0", 0]] as const) {
      expect(computer(ua, touch)).toBeNull();
    }
  });
});

// Intent (Back Tap in one tap each): jot serves signed shortcuts, and connect runs the shortcut by the name it imports under.
describe("back tap shortcuts", () => {
  it("serves each shortcut signed, named as its source defines it", () => {
    for (const s of SHORTCUTS) {
      const slug = s.file.replace(/^\/shortcuts\/|\.shortcut$/g, "");
      const source = readFileSync(new URL(`../shortcuts/${slug}.cherri`, import.meta.url), "utf8");
      expect(/^#define name (.+)$/m.exec(source)?.[1]).toBe(s.name);
      // iOS 15 and later import only signed shortcuts, which are Apple Encrypted Archives.
      expect(readFileSync(new URL(`../public${s.file}`, import.meta.url)).subarray(0, 4).toString()).toBe("AEA1");
    }
  });
});
