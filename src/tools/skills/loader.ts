// Skills loader: discovers SKILL.md files, exposes skill_list and skill_read tools.
import { defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { config } from "../../config.ts";

type SkillInfo = { name: string; description: string; path: string };

function getSkillsDir(): string {
  return path.join(config.root, "data", "skills");
}

export function discoverSkills(): SkillInfo[] {
  const dir = getSkillsDir();
  if (!existsSync(dir)) return [];
  const skills: SkillInfo[] = [];
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(dir, entry.name, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      try {
        const content = readFileSync(skillFile, "utf8");
        const match = content.match(/^---\n([\s\S]*?)\n---/);
        let name = entry.name;
        let description = "";
        if (match) {
          const nameMatch = match[1].match(/name:\s*(.+)/);
          const descMatch = match[1].match(/description:\s*(.+)/);
          if (nameMatch) name = nameMatch[1].trim();
          if (descMatch) description = descMatch[1].trim();
        }
        skills.push({ name, description, path: skillFile });
      } catch {}
    }
  } catch {}
  return skills;
}

export function createSkillsTools() {
  return [
    defineTool({
      name: "skill_list",
      description: "List all available skills with their names and descriptions. Use skill_read to load a skill's full instructions.",
      parameters: obj({}),
      replay: "safe",
      async execute() {
        const skills = discoverSkills();
        if (skills.length === 0) {
          return { output: [{ type: "text", text: "No skills available." }] };
        }
        const list = skills.map((s) => `- ${s.name}: ${s.description}`).join("\n");
        return { output: [{ type: "text", text: `Available skills:\n${list}` }] };
      },
    }),
    defineTool({
      name: "skill_read",
      description: "Read the full instructions of a skill by name. Use this when a task matches a skill's domain.",
      parameters: obj({ name: str() }),
      replay: "safe",
      async execute({ name }) {
        const skills = discoverSkills();
        const skill = skills.find((s) => s.name === name);
        if (!skill) {
          return { output: [{ type: "text", text: `Skill "${name}" not found. Available: ${skills.map((s) => s.name).join(", ")}` }], isError: true };
        }
        try {
          const content = readFileSync(skill.path, "utf8");
          return { output: [{ type: "text", text: content }] };
        } catch (err) {
          return { output: [{ type: "text", text: `Failed to read skill: ${String(err)}` }], isError: true };
        }
      },
    }),
  ];
}
