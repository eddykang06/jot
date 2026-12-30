// Install steps for each browser. Labels match the buttons exactly as the system shows them, so they keep its capitals.

/** Which install guide a browser needs. iPadOS reports a Mac, so touch support tells them apart. */
export function platform(ua, touchPoints = 0) {
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) {
    if (/CriOS|EdgiOS|FxiOS/.test(ua)) return "ios-browser";
    // Apps that open links in their own browser leave Safari out of the user agent and cannot add to the Home Screen.
    if (!/Safari\//.test(ua)) return "ios-in-app";
    // Safari 26 moved Add to Home Screen behind View More in the share sheet.
    return Number(/Version\/(\d+)/.exec(ua)?.[1]) >= 26 ? "ios-safari" : "ios-safari-old";
  }
  if (/Android/.test(ua)) return "android";
  if (/Macintosh/.test(ua) && /Version\/\d+.* Safari\//.test(ua)) return "mac-safari";
  return "desktop";
}

const step = (label, glyph, note, verb = "tap") => ({ label, glyph, note, verb });

/** One action per step, in order. Android and desktop Chrome or Edge install with one button instead when the browser offers it. */
export const STEPS = {
  "ios-safari": [
    step("Share", "share", "no share button? tap ··· first."),
    step("View More", "more"),
    step("Add to Home Screen", "add"),
    step("Add", null, "leave open as web app on."),
  ],
  "ios-safari-old": [
    step("Share", "share"),
    step("Add to Home Screen", "add", "scroll down to find it."),
    step("Add"),
  ],
  "ios-browser": [
    step("Share", "share", "in chrome it sits in the address bar."),
    step("Add to Home Screen", "add", "tap view more if it isn't showing."),
    step("Add"),
  ],
  "ios-in-app": [step("Open in Safari", "safari", "it's in this app's ··· menu. then follow the steps there.")],
  android: [step("⋮", null, "top right of chrome."), step("Add to Home screen", "add", "or install app."), step("Install")],
  "mac-safari": [step("File", null, "in the menu bar.", "click"), step("Add to Dock…", null, null, "click"), step("Add", null, null, "click")],
  desktop: [],
};

/** The iPhone shortcuts Back Tap runs, signed from shortcuts/*.cherri by scripts/shortcuts.sh. */
export const SHORTCUTS = [
  { name: "jot this", file: "/shortcuts/jot-this.shortcut" },
  { name: "jot a thought", file: "/shortcuts/jot-a-thought.shortcut" },
];

/** What is left in Settings once both shortcuts are added. A web page cannot open this screen itself. */
export const BACK_TAP = [
  step("Settings", "settings", null, "open"),
  step("Accessibility", "accessibility"),
  step("Touch", "touch"),
  step("Back Tap", "backtap", "at the bottom."),
  step("Double Tap", null, "then choose jot this. it's under shortcuts."),
  step("Triple Tap", null, "go back first, then choose jot a thought."),
];

/** Which computer a hotkey guide is for. Others have no system way to give an app a key. */
export function computer(ua, touchPoints = 0) {
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh/.test(ua) && touchPoints <= 1) return "mac";
  return null;
}

/** A key that opens jot from anywhere, with the box ready. Windows keeps it on the icon installing jot made. */
export const HOTKEY = {
  windows: [
    step("jot", null, "the icon on your desktop.", "right-click"),
    step("Properties", null, null, "click"),
    step("Shortcut key", null, "then press ctrl+alt+j.", "click"),
    step("OK", null, null, "click"),
  ],
  mac: [
    step("Shortcuts", null, "the app, in applications.", "open"),
    step("+", null, "for a new shortcut.", "click"),
    step("Open App", null, "search the actions for it, then choose jot as the app.", "add"),
    step("Shortcut Details", "info", "top right.", "click"),
    step("Add Keyboard Shortcut", null, "then press ctrl+option+j.", "click"),
  ],
};

/** 24px line drawings of the system buttons, drawn with the text color. */
export const GLYPHS = {
  share: '<path d="M12 14V3M8 7l4-4 4 4M8 10H6v11h12V10h-2"/>',
  more: '<circle cx="12" cy="12" r="9"/><path d="M8 10.5l4 4 4-4"/>',
  add: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/>',
  safari: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
  accessibility: '<circle cx="12" cy="4.5" r="1.5"/><path d="M5 8.5l7 1.5 7-1.5M12 10v4l-3 6M12 14l3 6"/>',
  touch: '<path d="M9 13V5.5a1.5 1.5 0 0 1 3 0V11m0-1.5a1.5 1.5 0 0 1 3 0V12m0-1a1.5 1.5 0 0 1 3 0v4a6 6 0 0 1-6 6h-.5a5 5 0 0 1-4-2l-2.8-3.8a1.5 1.5 0 0 1 2.3-1.9L9 16"/>',
  backtap: '<rect x="6" y="2.5" width="12" height="19" rx="3"/><path d="M10.5 12h.01M13.5 12h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/>',
};
