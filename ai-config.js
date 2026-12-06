// AI 자동 정리의 설정·모델 표·비용 계산. SDK를 불러오지 않는 가벼운 모듈이라 앱 시작 때 안전하게 쓴다.

// 가격은 참고 자료의 2026-10-06 기준(1M 토큰당 USD)이며 바뀔 수 있다. 화면의 비용은 '대략'으로만 표시한다.
export const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 — 가장 정확 (권장)", inUsd: 4, outUsd: 20, fallback: true },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 — 균형", inUsd: 2, outUsd: 10, fallback: true },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 — 가장 저렴·빠름", inUsd: 0.1, outUsd: 0.5, fallback: false },
];
export const DEFAULT_MODEL = MODELS[0].id;
export const MAX_TRANSCRIPT_CHARS = 150000;

export const estimateUsd = (modelId, usage) => {
  const m = MODELS.find((x) => x.id === modelId);
  if (!m || !usage) return null;
  return ((usage.input_tokens || 0) * m.inUsd + (usage.output_tokens || 0) * m.outUsd) / 1e6;
};

// ---- 설정(이 기기의 브라우저에만 저장) ----
const KEY = "call-notes:ai";
const EMPTY = { apiKey: "", model: DEFAULT_MODEL, auto: false, mask: true, consented: false };
export function loadAiSettings() {
  try { return { ...EMPTY, ...(JSON.parse(localStorage.getItem(KEY)) || {}) }; } catch { return { ...EMPTY }; }
}
export function saveAiSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch { return false; }
}
export function clearAiSettings() {
  try { localStorage.removeItem(KEY); } catch { /* 저장소를 못 쓰면 지울 것도 없다 */ }
}
