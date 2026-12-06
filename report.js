// 대장 기록 → 인쇄용 보고서 HTML. 브라우저 인쇄 기능으로 PDF 저장(한글 글꼴은 기기 글꼴을 쓰므로 깨지지 않는다).
import { fmtDuration, weekdayLabel } from "./ledger.js";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const FIELDS = [
  ["한 줄 요약", "headline"],
  ["핵심 내용", "summary"],
  ["할 일", "todo"],
  ["일정", "schedule"],
  ["메모", "memo"],
];

export function buildReportHtml(records, { title = "통화 정리 보고서", generatedAt = "" } = {}) {
  const blocks = records.map((r) => {
    const who = [r.name, r.phone].filter(Boolean).join(" · ") || "(상대방 미입력)";
    const rows = FIELDS.filter(([, k]) => r[k]).map(([label, k]) => `<tr><th>${label}</th><td>${esc(r[k])}</td></tr>`).join("");
    return `<section class="rpt-rec">
      <h2>${esc(r.date)}(${esc(weekdayLabel(r.date))}) ${esc(r.time)} · ${esc(fmtDuration(r.durationSec) || "길이 미상")}</h2>
      <div class="rpt-sub">${r.kind === "call" ? "통화" : "일반 녹음"} · ${esc(who)}${r.category ? " · " + esc(r.category) : ""}</div>
      ${rows ? `<table>${rows}</table>` : '<div class="rpt-empty">요약이 아직 없습니다.</div>'}
    </section>`;
  });
  return `<h1>${esc(title)}</h1><div class="rpt-meta">${records.length}건${generatedAt ? " · " + esc(generatedAt) : ""}</div>${blocks.join("")}`;
}
