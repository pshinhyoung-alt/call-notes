// AI 자동 정리의 설정·모델 표·비용 계산. SDK를 불러오지 않는 가벼운 모듈이라 앱 시작 때 안전하게 쓴다.

// 가격은 참고 자료의 2026-10-06 기준(1M 토큰당 USD)이며 바뀔 수 있다. 화면의 비용은 '대략'으로만 표시한다.
export const MODELS = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 — 가장 저렴 (기본)", inUsd: 0.1, outUsd: 0.5, fallback: false },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 — 균형", inUsd: 2, outUsd: 10, fallback: true },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 — 가장 정확, 비용 큼", inUsd: 4, outUsd: 20, fallback: true },
];
export const DEFAULT_MODEL = "claude-haiku-5-5"; // 비용을 우선해 가장 저렴한 모델이 기본. 중요한 통화만 Opus로 바꿔 쓴다.
export const DEFAULT_MONTHLY_LIMIT_USD = 1;
export const MAX_TRANSCRIPT_CHARS = 150000;

export const estimateUsd = (modelId, usage) => {
  const m = MODELS.find((x) => x.id === modelId);
  if (!m || !usage) return null;
  return ((usage.input_tokens || 0) * m.inUsd + (usage.output_tokens || 0) * m.outUsd) / 1e6;
};

// 이번 달(한국 시간 기준) AI 사용액 추정치. 대장 기록의 AI 사용 기록(마지막 사용 시각 기준)을 더한다.
const kstMonth = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit" }).format(new Date(ms));
export function monthSpendUsd(records, now = Date.now()) {
  const cur = kstMonth(now);
  return records.reduce((n, r) => (r.ai && r.ai.at && kstMonth(r.ai.at) === cur ? n + (r.ai.usd || 0) : n), 0);
}

// ---- 설정(이 기기의 브라우저에만 저장) ----
const KEY = "call-notes:ai";
const EMPTY = { apiKey: "", model: DEFAULT_MODEL, auto: false, mask: true, consented: false, monthlyLimitUsd: DEFAULT_MONTHLY_LIMIT_USD };
export function loadAiSettings() {
  try { return { ...EMPTY, ...(JSON.parse(localStorage.getItem(KEY)) || {}) }; } catch { return { ...EMPTY }; }
}
export function saveAiSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch { return false; }
}
export function clearAiSettings() {
  try { localStorage.removeItem(KEY); } catch { /* 저장소를 못 쓰면 지울 것도 없다 */ }
}
