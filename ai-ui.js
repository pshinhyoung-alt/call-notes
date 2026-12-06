// 'AI 자동 정리' 설정 카드. 설정하기 전에는 아무것도 전송하지 않는다.
import { DEFAULT_MONTHLY_LIMIT_USD, MODELS, clearAiSettings, loadAiSettings, saveAiSettings } from "./ai-config.js"; // SDK 없이 가벼운 설정 모듈만 시작할 때 불러온다

const $ = (id) => document.getElementById(id);
const msg = (t) => { $("aiSettingsMsg").textContent = t; };

// 일반 API 키만 허용한다. 관리자 키(sk-ant-admin…)는 조직 전체를 건드릴 수 있어 이 앱에 넣으면 안 된다.
export function checkKeyFormat(k) {
  if (!k) return "";
  if (/^sk-ant-admin/i.test(k)) return "관리자 키는 쓰지 마세요. 일반 API 키(sk-ant-api…)를 만드세요.";
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(k)) return "API 키 형식이 아닙니다. sk-ant-로 시작하는 키 전체를 붙여 넣으세요.";
  return "";
}

$("aiModel").replaceChildren(...MODELS.map((m) => Object.assign(document.createElement("option"), { value: m.id, textContent: m.label })));

const s0 = loadAiSettings();
$("aiKey").value = s0.apiKey;
$("aiModel").value = MODELS.some((m) => m.id === s0.model) ? s0.model : MODELS[0].id;
$("aiMask").checked = s0.mask;
$("aiLimit").value = String(s0.monthlyLimitUsd);
$("aiAuto").checked = s0.auto && s0.consented;

// 한도 입력: 비우거나 잘못 입력하면 기본값, 0이면 제한 없음
const limitValue = () => { const v = parseFloat($("aiLimit").value); return Number.isFinite(v) && v >= 0 ? v : DEFAULT_MONTHLY_LIMIT_USD; };
const current = () => ({ ...loadAiSettings(), apiKey: $("aiKey").value.trim(), model: $("aiModel").value, mask: $("aiMask").checked, auto: $("aiAuto").checked, monthlyLimitUsd: limitValue() });

// 자동 실행은 처음 켤 때 한 번 분명히 동의를 받는다.
$("aiAuto").addEventListener("change", () => {
  if (!$("aiAuto").checked) return;
  const ok = confirm("자동 실행을 켜면, 변환이 끝날 때마다 전사문이 Anthropic(Claude) 서버로 전송되고 사용료가 청구됩니다.\n\n켤까요?");
  if (!ok) { $("aiAuto").checked = false; return; }
  const c = current();
  saveAiSettings({ ...c, consented: true });
  msg("자동 실행을 켰습니다. 이제 변환이 끝나면 AI 정리까지 자동으로 진행됩니다(키를 먼저 저장하세요).");
});

$("aiSave").addEventListener("click", () => {
  const c = current();
  const bad = checkKeyFormat(c.apiKey);
  if (bad) { msg(bad); return; }
  if (c.auto && !c.apiKey) { msg("자동 실행을 쓰려면 API 키가 필요합니다."); return; }
  const prev = loadAiSettings();
  const ok = saveAiSettings({ ...c, consented: prev.consented || c.auto });
  msg(ok ? "설정을 이 폰에 저장했습니다." : "저장소를 쓸 수 없어 이번 접속 동안만 유지됩니다.");
});

$("aiTest").addEventListener("click", async () => {
  const c = current();
  const bad = checkKeyFormat(c.apiKey) || (c.apiKey ? "" : "API 키를 먼저 입력하세요.");
  if (bad) { msg(bad); return; }
  $("aiTest").disabled = true;
  msg("연결을 확인하는 중…");
  try {
    const { testConnection } = await import("./ai-client.js"); // SDK는 실제로 쓸 때만 불러온다
    const r = await testConnection({ apiKey: c.apiKey, model: c.model });
    msg(`연결되었습니다(${r.model}). 이 시험은 아주 작은 요청이라 비용이 거의 들지 않습니다.`);
  } catch (err) { msg("연결하지 못했습니다: " + err.message); }
  finally { $("aiTest").disabled = false; }
});

$("aiForget").addEventListener("click", () => {
  if (!confirm("저장된 API 키와 AI 설정을 지울까요? (이미 대장에 저장된 내용은 그대로 남습니다.)")) return;
  clearAiSettings();
  $("aiKey").value = ""; $("aiLimit").value = String(DEFAULT_MONTHLY_LIMIT_USD); $("aiAuto").checked = false; $("aiMask").checked = true; $("aiModel").value = MODELS[0].id;
  msg("설정을 지웠습니다.");
});
