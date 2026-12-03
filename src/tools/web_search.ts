// Brave Web Search tool — searches the web for current information.
import { defineTool } from "@earendil-works/pi-durable";
import { num, obj, str } from "@earendil-works/pi-schema";
import { config } from "../config.ts";

export function createWebSearchTool() {
  return defineTool({
    name: "web_search",
    description:
      "Search the web for current information, news, documentation, or any topic. Returns titles, URLs, and snippets.",
    parameters: obj({
      query: str(),
      count: num(),
    }),
    replay: "safe",
    async execute({ query, count }, _api) {
      if (!config.braveApiKey) {
        return { output: [{ type: "text", text: "web_search not configured (missing BRAVE_API_KEY)" }], isError: true };
      }
      try {
        const url = new URL("https://api.search.brave.com/res/v1/web/search");
        url.searchParams.set("q", query);
        url.searchParams.set("count", String(Math.min(count || 5, 20)));
        const res = await fetch(url.toString(), {
          headers: {
            Accept: "application/json",
            "Accept-Encoding": "gzip",
            "X-Subscription-Token": config.braveApiKey,
          },
        });
        if (!res.ok) {
          const text = await res.text();
          return { output: [{ type: "text", text: `Brave API error ${res.status}: ${text.slice(0, 300)}` }], isError: true };
        }
        const data = await res.json();
        const results = (data.web?.results || []).map(
          (r: { title?: string; url?: string; description?: string }) =>
            `**${r.title}**\n${r.url}\n${r.description?.slice(0, 200) || ""}`,
        );
        if (results.length === 0) {
          return { output: [{ type: "text", text: `No results for "${query}"` }] };
        }
        return { output: [{ type: "text", text: results.join("\n\n") }] };
      } catch (err) {
        return { output: [{ type: "text", text: `Search failed: ${String(err)}` }], isError: true };
      }
    },
  });
}
