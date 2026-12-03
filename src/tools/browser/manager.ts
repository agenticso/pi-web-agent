// Browser manager: persistent Playwright contexts per session, human takeover flag.
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "../../config.ts";

const BROWSER_PATH = "/usr/bin/chromium";

type SessionBrowser = {
  context: BrowserContext;
  page: Page;
  held: boolean; // human takeover flag
  createdAt: number;
};

const browsers = new Map<string, SessionBrowser>();

export async function getBrowser(sessionId: string): Promise<SessionBrowser> {
  if (browsers.has(sessionId)) return browsers.get(sessionId)!;
  
  const profileDir = path.join(config.root, "data", "browser-profile", String(sessionId));
  mkdirSync(profileDir, { recursive: true });
  
  const headless = !process.env.DISPLAY; // headed if DISPLAY available
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: BROWSER_PATH,
    headless,
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    viewport: { width: 1280, height: 800 },
  });
  const page = context.pages()[0] || (await context.newPage());
  const sb: SessionBrowser = { context, page, held: false, createdAt: Date.now() };
  browsers.set(sessionId, sb);
  return sb;
}

export function getSessionBrowser(sessionId: string): SessionBrowser | undefined {
  return browsers.get(sessionId);
}

export async function closeBrowser(sessionId: string): Promise<void> {
  const sb = browsers.get(sessionId);
  if (sb) {
    await sb.context.close().catch(() => {});
    browsers.delete(sessionId);
  }
}

export function setHeld(sessionId: string, held: boolean): boolean {
  const sb = browsers.get(sessionId);
  if (sb) {
    sb.held = held;
    return true;
  }
  return false;
}

export function isHeld(sessionId: string): boolean {
  return browsers.get(sessionId)?.held || false;
}

export async function screenshot(sessionId: string): Promise<Buffer | null> {
  const sb = browsers.get(sessionId);
  if (!sb) return null;
  try {
    return await sb.page.screenshot({ type: "jpeg", quality: 60 });
  } catch {
    return null;
  }
}
