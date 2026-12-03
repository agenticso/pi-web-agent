// Browser automation tools for the agent.
import { defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str, num } from "@earendil-works/pi-schema";
import { getBrowser, getSessionBrowser, isHeld } from "./manager.ts";
import { bus } from "../../runtime/events.ts";

async function guardHeld(sessionId: string): Promise<string | null> {
  if (isHeld(sessionId)) return "Browser is held by user (takeover active). Release takeover first.";
  return null;
}

function getSessionId(api: { conversationId?: unknown }): string {
  return String(api.conversationId || "");
}

export function createBrowserTools() {
  return [
    defineTool({
      name: "browser_navigate",
      description: "Navigate the browser to a URL. Returns the page title and URL.",
      parameters: obj({ url: str() }),
      replay: "unsafe",
      async execute({ url }, api) {
        const sid = getSessionId(api);
        const held = await guardHeld(sid);
        if (held) return { output: [{ type: "text", text: held }], isError: true };
        // SSRF guard: block internal/link-local/metadata IPs
        try {
          const parsed = new URL(url);
          const hostname = parsed.hostname;
          if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" ||
              hostname.startsWith("10.") || hostname.startsWith("192.168.") || hostname.startsWith("172.") ||
              hostname.startsWith("169.254.") || hostname === "0.0.0.0") {
            return { output: [{ type: "text", text: "SSRF blocked: internal addresses not allowed" }], isError: true };
          }
        } catch {}
        try {
          const { page } = await getBrowser(sid);
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
          const title = await page.title();
          const finalUrl = page.url();
          await bus.emit("browser.nav", { url: finalUrl, title }, sid);
          return { output: [{ type: "text", text: `Title: ${title}\nURL: ${finalUrl}` }] };
        } catch (err) {
          return { output: [{ type: "text", text: `Navigation failed: ${String(err)}` }], isError: true };
        }
      },
    }),

    defineTool({
      name: "browser_click",
      description: "Click an element on the page by CSS selector.",
      parameters: obj({ selector: str() }),
      replay: "unsafe",
      async execute({ selector }, api) {
        const sid = getSessionId(api);
        const held = await guardHeld(sid);
        if (held) return { output: [{ type: "text", text: held }], isError: true };
        try {
          const sb = getSessionBrowser(sid);
          if (!sb) return { output: [{ type: "text", text: "Browser not open. Use browser_navigate first." }], isError: true };
          await sb.page.click(selector, { timeout: 10000 });
          await bus.emit("browser.nav", { url: sb.page.url(), title: await sb.page.title() }, sid);
          return { output: [{ type: "text", text: `Clicked: ${selector}` }] };
        } catch (err) {
          return { output: [{ type: "text", text: `Click failed: ${String(err)}` }], isError: true };
        }
      },
    }),

    defineTool({
      name: "browser_type",
      description: "Type text into an input field by CSS selector.",
      parameters: obj({ selector: str(), text: str() }),
      replay: "unsafe",
      async execute({ selector, text }, api) {
        const sid = getSessionId(api);
        const held = await guardHeld(sid);
        if (held) return { output: [{ type: "text", text: held }], isError: true };
        try {
          const sb = getSessionBrowser(sid);
          if (!sb) return { output: [{ type: "text", text: "Browser not open." }], isError: true };
          await sb.page.fill(selector, text, { timeout: 10000 });
          return { output: [{ type: "text", text: `Typed into: ${selector}` }] };
        } catch (err) {
          return { output: [{ type: "text", text: `Type failed: ${String(err)}` }], isError: true };
        }
      },
    }),

    defineTool({
      name: "browser_scroll",
      description: "Scroll the page down or up.",
      parameters: obj({ direction: str(), amount: opt(num()) }),
      replay: "unsafe",
      async execute({ direction, amount }, api) {
        const sid = getSessionId(api);
        const held = await guardHeld(sid);
        if (held) return { output: [{ type: "text", text: held }], isError: true };
        try {
          const sb = getSessionBrowser(sid);
          if (!sb) return { output: [{ type: "text", text: "Browser not open." }], isError: true };
          const px = (amount || 500) * (direction === "up" ? -1 : 1);
          await sb.page.mouse.wheel(0, px);
          return { output: [{ type: "text", text: `Scrolled ${direction} ${amount || 500}px` }] };
        } catch (err) {
          return { output: [{ type: "text", text: `Scroll failed: ${String(err)}` }], isError: true };
        }
      },
    }),

    defineTool({
      name: "browser_get_content",
      description: "Get the text content of the page or a specific element.",
      parameters: obj({ selector: opt(str()) }),
      replay: "safe",
      async execute({ selector }, api) {
        const sid = getSessionId(api);
        try {
          const sb = getSessionBrowser(sid);
          if (!sb) return { output: [{ type: "text", text: "Browser not open." }], isError: true };
          if (selector) {
            const text = await sb.page.textContent(selector);
            return { output: [{ type: "text", text: text || "(empty)" }] };
          }
          const text = await sb.page.evaluate(() => document.body?.innerText?.slice(0, 5000) || "");
          return { output: [{ type: "text", text }] };
        } catch (err) {
          return { output: [{ type: "text", text: `Get content failed: ${String(err)}` }], isError: true };
        }
      },
    }),

    defineTool({
      name: "browser_screenshot",
      description: "Take a screenshot of the current page. Returns base64 JPEG.",
      parameters: obj({}),
      replay: "safe",
      async execute(_args, api) {
        const sid = getSessionId(api);
        try {
          const sb = getSessionBrowser(sid);
          if (!sb) return { output: [{ type: "text", text: "Browser not open." }], isError: true };
          const buf = await sb.page.screenshot({ type: "jpeg", quality: 50 });
          // Emit frame event for live view
          await bus.emit("browser.frame", { jpeg: buf.toString("base64") }, sid);
          return { output: [{ type: "text", text: `Screenshot captured (${buf.length} bytes)` }] };
        } catch (err) {
          return { output: [{ type: "text", text: `Screenshot failed: ${String(err)}` }], isError: true };
        }
      },
    }),

    defineTool({
      name: "browser_go_back",
      description: "Go back to the previous page.",
      parameters: obj({}),
      replay: "unsafe",
      async execute(_args, api) {
        const sid = getSessionId(api);
        const held = await guardHeld(sid);
        if (held) return { output: [{ type: "text", text: held }], isError: true };
        try {
          const sb = getSessionBrowser(sid);
          if (!sb) return { output: [{ type: "text", text: "Browser not open." }], isError: true };
          await sb.page.goBack({ waitUntil: "domcontentloaded" });
          return { output: [{ type: "text", text: `Back to: ${sb.page.url()}` }] };
        } catch (err) {
          return { output: [{ type: "text", text: `Go back failed: ${String(err)}` }], isError: true };
        }
      },
    }),
  ];
}
