// Bearer-token auth. Token lives in data/access-token (mode 600), shared with the legacy server.
import { readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import crypto from "node:crypto";
import { config } from "../config.ts";

let token = "";
export function loadToken(): string {
	if (!token) {
		if (!existsSync(config.tokenFile)) throw new Error(`access token file missing: ${config.tokenFile}`);
		token = readFileSync(config.tokenFile, "utf8").trim();
	}
	return token;
}

export function checkAuth(req: { headers: Record<string, unknown> }, url: URL): boolean {
	const h = req.headers.authorization;
	const given = typeof h === "string" && h.startsWith("Bearer ") ? h.slice(7) : url.searchParams.get("token");
	if (!given) return false;
	const a = Buffer.from(String(given));
	const b = Buffer.from(loadToken());
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function rotateToken(): string {
	token = crypto.randomBytes(18).toString("hex");
	writeFileSync(config.tokenFile, token, { mode: 0o600 });
	chmodSync(config.tokenFile, 0o600);
	return token;
}
