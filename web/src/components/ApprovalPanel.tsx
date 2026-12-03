import { useState, useEffect } from "react";
import { useApp } from "../store/app";
import { t } from "../lib/i18n";

type Approval = {
  key: string;
  toolName: string;
  argumentsDigest: string;
  klass: string;
  sessionId: string;
  createdAt: number;
};

async function fetchApprovals(token: string): Promise<Approval[]> {
  const res = await fetch("/api/approvals", { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) return [];
  const data = await res.json();
  return data.apvals || data.approvals || [];
}

async function decide(key: string, action: "approve" | "reject", token: string, comment?: string) {
  await fetch(`/api/approvals/${key}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ comment }),
  });
}

export default function ApprovalPanel() {
  const lang = useApp((s) => s.lang);
  const token = useApp((s) => s.token);
  const [approvals, setApprovals] = useState<Approval[]>([]);

  useEffect(() => {
    const load = () => fetchApprovals(token).then(setApprovals).catch(() => {});
    load();
    const interval = setInterval(load, 3000);
    return () => clearInterval(interval);
  }, [token]);

  const handle = async (key: string, action: "approve" | "reject") => {
    await decide(key, action, token);
    setApprovals((prev) => prev.filter((a) => a.key !== key));
  };

  if (approvals.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 w-80 rounded-lg shadow-lg p-3 space-y-2 z-50"
      style={{ background: "var(--panel)", border: "1px solid var(--accent)" }}
    >
      <div className="text-sm font-semibold" style={{ color: "var(--accent)" }}>
        ⚠️ {approvals.length} Pending Approval{approvals.length > 1 ? "s" : ""}
      </div>
      {approvals.map((a) => (
        <div key={a.key} className="p-2 rounded text-xs space-y-1" style={{ background: "var(--bg)" }}>
          <div className="font-medium">{a.toolName} <span className="opacity-50">({a.klass})</span></div>
          <div className="opacity-70 truncate">{a.argumentsDigest.slice(0, 60)}...</div>
          <div className="flex gap-2 mt-2">
            <button
              onClick={() => handle(a.key, "approve")}
              className="flex-1 py-1 rounded font-medium"
              style={{ background: "#064e3b", color: "#6ee7b7" }}
            >
              ✓ Approve
            </button>
            <button
              onClick={() => handle(a.key, "reject")}
              className="flex-1 py-1 rounded font-medium"
              style={{ background: "#7f1d1d", color: "#fca5a5" }}
            >
              ✗ Reject
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
