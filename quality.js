// 전사 결과가 깨졌는지(예: WebGPU 계산 오류로 "!!!!!…"만 나옴) 판단한다.
// 정상 문장은 글자 종류가 다양하므로, 한 글자가 대부분이거나 글자 종류가 극히 적으면 깨진 것으로 본다.

export function isGarbage(text, durationSec = 0) {
  const s = (text || "").replace(/\s+/g, "");
  if (s.length === 0) return durationSec > 20; // 20초 넘는 녹음이 통째로 비면 의심(무음 파일이면 재시도해도 같다)
  if (s.length < 20) return false; // 너무 짧으면 판단하지 않는다
  const freq = new Map();
  for (const ch of s) freq.set(ch, (freq.get(ch) || 0) + 1);
  const top = Math.max(...freq.values());
  return top / s.length > 0.6 || freq.size <= 3;
}
