// 앱이 직접 Claude를 불러 통화 전사문을 정리한다(선택 기능). 공식 Anthropic SDK(vendor/에 고정 버전을 묶어 둠)를 쓴다.
// 사용자가 직접 넣은 API 키로, 사용자가 허용했을 때만 전송한다. 키는 이 기기의 브라우저에만 저장된다.
import { Anthropic } from "./vendor/anthropic-sdk.js";
import { AI_SCHEMA, buildAiMessages, parseAiResult } from "./ai-result.js";
import { maskSensitive } from "./mask.js";
import { DEFAULT_MODEL, MAX_TRANSCRIPT_CHARS, MODELS, estimateUsd } from "./ai-config.js";

export { DEFAULT_MODEL, MAX_TRANSCRIPT_CHARS, MODELS, estimateUsd }; // 편의상 다시 내보냄

const FALLBACK_BETA = "server-side-fallback-2026-07-01"; // 안전 정책으로 거부되면 서버가 대체 모델로 다시 처리(거부될 때만)

// SDK의 오류를 사용자가 이해할 수 있는 한국어 문장으로 바꾼다.
export function explainError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "API 키가 올바르지 않거나 만료되었습니다. 키를 다시 확인하세요.";
  if (err instanceof Anthropic.PermissionDeniedError) return "이 키로는 이 모델을 쓸 수 없습니다(권한 없음). 다른 모델을 고르거나 키 권한을 확인하세요.";
  if (err instanceof Anthropic.RateLimitError) return "요청이 너무 많거나 사용 한도에 걸렸습니다. 잠시 뒤 다시 시도하세요.";
  if (err instanceof Anthropic.BadRequestError) {
    if (/credit balance|billing/i.test(err.message || "")) return "API 크레딧이 부족합니다. console.anthropic.com에서 결제·크레딧을 확인하세요.";
    return `요청이 거부되었습니다: ${err.message}`;
  }
  if (err instanceof Anthropic.APIConnectionError) return "인터넷에 연결할 수 없거나 응답이 없습니다. 연결을 확인하고 다시 시도하세요.";
  if (err instanceof Anthropic.APIError) return `AI 서버 오류(${err.status ?? "?"}): ${err.message}`;
  return err?.message || String(err);
}

const makeClient = ({ apiKey, baseURL, maxRetries = 2 }) =>
  new Anthropic({
    apiKey,
    baseURL,
    maxRetries,
    timeout: 180000,
    // 정적 웹 앱이라 키를 서버에 둘 곳이 없다. 사용자 본인의 키를 이 기기에서만 쓰고 api.anthropic.com으로만 보낸다.
    dangerouslyAllowBrowser: true,
  });

// 한 통화의 전사문을 정리한다. 반환: { ai(parseAiResult 결과), usage, usd, model }
export async function summarizeTranscript({ apiKey, model = DEFAULT_MODEL, kind, who, base, text, maskNumbers = true, baseURL, maxRetries }) {
  if (!apiKey) throw new Error("API 키를 먼저 입력하세요.");
  const spec = MODELS.find((m) => m.id === model);
  if (!spec) throw new Error("지원하지 않는 모델입니다.");
  const body = maskNumbers ? maskSensitive(text) : text;
  if (!body.trim()) throw new Error("전사문이 비어 있습니다.");
  if (body.length > MAX_TRANSCRIPT_CHARS) {
    throw new Error(`전사문이 너무 깁니다(${body.length.toLocaleString()}자). ${MAX_TRANSCRIPT_CHARS.toLocaleString()}자 이하로 나눠서 정리하세요.`);
  }
  const { system, user } = buildAiMessages({ kind, who, base, text: body });
  const params = {
    model,
    max_tokens: 8000,
    system,
    messages: [{ role: "user", content: user }],
    output_config: { effort: "medium", format: { type: "json_schema", schema: AI_SCHEMA } },
  };
  const client = makeClient({ apiKey, baseURL, maxRetries });
  let res;
  try {
    res = spec.fallback
      ? await client.beta.messages.create({ ...params, betas: [FALLBACK_BETA], fallbacks: "default" })
      : await client.messages.create(params);
  } catch (err) {
    throw new Error(explainError(err));
  }
  if (res.stop_reason === "refusal") throw new Error("AI가 안전 정책상 이 내용을 정리하지 않았습니다. 전사문을 확인하거나 다른 모델로 시도하세요.");
  if (res.stop_reason === "max_tokens") throw new Error("AI 답변이 길이 제한에서 잘렸습니다. 전사문을 줄여서 다시 시도하세요.");
  const text2 = (res.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  if (!text2.trim()) throw new Error("AI 답변이 비어 있습니다. 다시 시도하세요.");
  let ai;
  try { ai = parseAiResult(text2); }
  catch (err) { throw new Error(`AI 답변을 읽지 못했습니다: ${err.message}`); }
  return { ai, usage: res.usage, usd: estimateUsd(model, res.usage), model: res.model || model };
}

// 키가 유효한지 확인하는 아주 작은 요청(비용은 거의 없다).
export async function testConnection({ apiKey, model = DEFAULT_MODEL, baseURL, maxRetries }) {
  if (!apiKey) throw new Error("API 키를 먼저 입력하세요.");
  const client = makeClient({ apiKey, baseURL, maxRetries });
  try {
    const res = await client.messages.create({ model, max_tokens: 64, messages: [{ role: "user", content: "연결 확인입니다. '확인'이라고만 답하세요." }] });
    return { model: res.model || model };
  } catch (err) {
    throw new Error(explainError(err));
  }
}
