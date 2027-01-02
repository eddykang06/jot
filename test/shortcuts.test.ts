import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type Plist = string | boolean | number | Plist[] | { [key: string]: Plist };

// A minimal reader for the XML property list Cherri writes.
function parsePlist(xml: string): Plist {
  const tokens = [...xml.matchAll(/<(\/?)(\w+)(\/?)>([^<]*)/g)];
  let i = 0;
  const value = (): Plist => {
    const [, , tag, selfClose, text] = tokens[i++];
    if (selfClose) return tag === "true";
    if (tag === "string") { i++; return text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"); }
    if (tag === "integer" || tag === "real") { i++; return Number(text); }
    if (tag === "array") {
      const out: Plist[] = [];
      while (tokens[i][1] !== "/") out.push(value());
      i++;
      return out;
    }
    const out: { [key: string]: Plist } = {};
    while (tokens[i][1] !== "/") {
      const key = tokens[i][4];
      i += 2;
      out[key] = value();
    }
    i++;
    return out;
  };
  return value();
}

const cherri = process.env.CHERRI || "cherri";
const installed = (() => { try { execFileSync(cherri, ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();

function compile(source: string) {
  const dir = mkdtempSync(join(tmpdir(), "jot-shortcut-"));
  try {
    const text = readFileSync(join(process.cwd(), "shortcuts", source), "utf8");
    writeFileSync(join(dir, source), text);
    execFileSync(cherri, [source, "--skip-sign", "-d", "--no-ansi"], { stdio: "ignore", cwd: dir });
    const name = /^#define name (.+)$/m.exec(text)![1];
    const plist = readFileSync(join(dir, `${name}.plist`), "utf8");
    const actions = (parsePlist(plist) as { WFWorkflowActions: { [k: string]: any }[] }).WFWorkflowActions;
    return actions.map((a) => ({ id: String(a.WFWorkflowActionIdentifier).split(".").pop()!, p: a.WFWorkflowActionParameters ?? {} }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Intent (the captain's report: double tap said "jot isn't connected" after connecting): connect must leave a file named jot.json,
// because Save File gives plain text its own extension, and must confirm it before saying "jot is connected".
describe.skipIf(!installed)("jot this connect", () => {
  const actions = compile("jot-this.cherri");
  const at = (id: string, from = 0) => actions.findIndex((a, n) => n >= from && a.id === id);

  it("names the text jot.json and saves that renamed item, not the original text", () => {
    const rename = at("setitemname");
    const save = at("save");
    expect(rename).toBeGreaterThan(-1);
    expect(actions[rename].p.WFName).toBe("jot.json");
    expect(actions[rename].p.WFDontIncludeFileExtension).toBe(true);
    expect(actions[save].p.WFFileDestinationPath).toBe("jot.json");
    const named = actions.find((a, n) => n > rename && n < save && a.id === "setvariable")!.p.WFVariableName;
    expect(actions[save].p.WFInput.Value.VariableName).toBe(named);
  });

  it("reads jot.json back after saving and shows jot is connected only inside that check", () => {
    const save = at("save");
    const read = at("open", save);
    expect(actions[read].p.WFGetFilePath).toBe("jot.json");
    expect(actions[read].p.WFFileErrorIfNotFound).toBe(false);
    const titles = actions.slice(read).filter((a) => a.id === "notification" || a.id === "alert");
    expect(titles[0].id).toBe("notification");
    expect(titles[0].p.WFNotificationActionTitle).toBe("jot is connected");
    expect(titles[1].id).toBe("alert");
    expect(titles[1].p.WFAlertActionTitle).toBe("the connection did not save");
  });
});
