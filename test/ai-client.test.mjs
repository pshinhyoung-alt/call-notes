import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { MAX_TRANSCRIPT_CHARS, MODELS, estimateUsd, summarizeTranscript, testConnection } from "../ai-client.js";
import { AI_SCHEMA, buildAiMessages, CATEGORIES } from "../ai-result.js";
import { DEFAULT_MODEL, DEFAULT_MONTHLY_LIMIT_USD, monthSpendUsd } from "../ai-config.js";

// ---- 실제 API 흉내(가짜 서버). 진짜 키·진짜 서버는 쓰지 않는다. ----
let server, baseURL;
const seen = [];
let respond = () => ({ status: 500, body: {} });

test.before(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const rec = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null };
      seen.push(rec);
      const r = respond(rec);
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  baseURL = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => { seen.length = 0; });

const AI_OBJ = {
  headline: "계약서 확인 일정 협의",
  summary: "내일 강남역에서 계약서 확인\n견적서는 금요일까지",
  todo: ["견적서 보내기 (본인 / 금요일)"],
  events: [{ title: "계약서 확인", date: "2026-12-04", start: "10:00", end: "11:00", location: "강남역", certain: true }],
  category: "계약", person: "홍길동", phone: "", uncertain: ["금액이 불확실"],
};
const okMessage = (model, extra = {}) => ({
  status: 200,
  body: {
    id: "msg_test", type: "message", role: "assistant", model,
    content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: JSON.stringify(AI_OBJ) }],
    stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 1200, output_tokens: 350 },
    ...extra,
  },
});
const args = (over = {}) => ({
  apiKey: "sk-ant-TESTKEY", baseURL, maxRetries: 0, kind: "call", who: "홍길동상사", base: "2026-12-03T12:18",
  text: "내일 오전 10시에 강남역에서 계약서 확인하기로 했어요. 금요일까지 견적서 보내주세요.", ...over,
});

test("정상 호출(Opus): 결과 해석, 요청 형식(헤더·본문·거부 대체·구조화 출력)", async () => {
  respond = () => okMessage("claude-opus-5-5");
  const r = await summarizeTranscript(args({ model: "claude-opus-5-5" }));
  assert.equal(r.ai.headline, "계약서 확인 일정 협의");
  assert.equal(r.ai.events[0].location, "강남역");
  assert.equal(r.ai.memo, "[확인 필요] 금액이 불확실");
  assert.deepEqual(r.usage, { input_tokens: 1200, output_tokens: 350 });
  assert.ok(Math.abs(r.usd - (1200 * 4 + 350 * 20) / 1e6) < 1e-12);

  assert.equal(seen.length, 1);
  const q = seen[0];
  assert.equal(q.method, "POST");
  assert.ok(q.url.startsWith("/v1/messages"), q.url);
  assert.equal(q.headers.authorization, "Bearer sk-ant-TESTKEY"); // 공식 SDK 1.x는 키를 Authorization Bearer로 보낸다
  assert.ok(q.headers["anthropic-version"]);
  assert.equal(q.headers["anthropic-dangerous-direct-browser-access"], "true"); // 브라우저에서 직접 호출함을 SDK가 알림
  assert.ok(q.headers["anthropic-beta"].includes("server-side-fallback-2026-07-01"), q.headers["anthropic-beta"]);
  assert.equal(q.body.model, "claude-opus-5-5");
  assert.equal(q.body.fallbacks, "default");
  assert.equal(q.body.max_tokens, 8000);
  assert.equal(q.body.output_config.effort, "medium");
  assert.equal(q.body.output_config.format.type, "json_schema");
  assert.deepEqual(q.body.output_config.format.schema, AI_SCHEMA);
  for (const forbidden of ["temperature", "top_p", "top_k", "thinking", "budget_tokens"]) assert.ok(!(forbidden in q.body), `${forbidden}은 보내면 안 됨`);
  assert.equal(q.body.messages.length, 1);
  assert.equal(q.body.messages[0].role, "user");
  assert.ok(q.body.messages[0].content.includes("2026-12-03 12:18") && q.body.messages[0].content.includes("[전사문]"));
  assert.ok(q.body.system.includes("uncertain") && q.body.system.includes("요청이나 가정은 넣지 않습니다"));
});

test("Haiku: 거부 대체(beta) 없이 일반 요청", async () => {
  respond = () => okMessage("claude-haiku-5-5");
  await summarizeTranscript(args({ model: "claude-haiku-5-5" }));
  const q = seen[0];
  assert.ok(!(q.headers["anthropic-beta"] || "").includes("server-side-fallback"));
  assert.ok(!("fallbacks" in q.body));
  assert.ok(!q.url.includes("beta=true"));
});

test("번호 가리기: 켜면 전화번호가 전송되지 않고, 끄면 그대로 전송", async () => {
  respond = () => okMessage("claude-opus-5-5");
  const text = "연락처는 010-1234-5678이고 계좌는 110-123-456789입니다. 2026-12-06 오후 2시에 봐요.";
  await summarizeTranscript(args({ text, maskNumbers: true }));
  const sent = seen[0].body.messages[0].content;
  assert.ok(!sent.includes("010-1234-5678") && !sent.includes("110-123-456789"));
  assert.ok(sent.includes("[전화번호]") && sent.includes("[계좌번호]") && sent.includes("2026-12-06"));
  await summarizeTranscript(args({ text, maskNumbers: false }));
  assert.ok(seen[1].body.messages[0].content.includes("010-1234-5678"));
});

test("오류를 한국어 안내로 변환", async () => {
  const cases = [
    [401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, /API 키가 올바르지 않/],
    [403, { type: "error", error: { type: "permission_error", message: "no" } }, /권한 없음/],
    [429, { type: "error", error: { type: "rate_limit_error", message: "slow" } }, /요청이 너무 많/],
    [400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, /크레딧이 부족/],
    [400, { type: "error", error: { type: "invalid_request_error", message: "bad field" } }, /요청이 거부되었습니다: .*bad field/],
    [500, { type: "error", error: { type: "api_error", message: "boom" } }, /AI 서버 오류\(500\)/],
  ];
  for (const [status, body, re] of cases) {
    respond = () => ({ status, body });
    await assert.rejects(summarizeTranscript(args()), re, `HTTP ${status}`);
  }
});

test("서버에 연결할 수 없으면 연결 안내", async () => {
  await assert.rejects(summarizeTranscript(args({ baseURL: "http://127.0.0.1:1" })), /인터넷에 연결할 수 없거나/);
});

test("거부·잘림·빈 답변·깨진 답변 처리", async () => {
  respond = () => okMessage("claude-opus-5-5", { stop_reason: "refusal", stop_details: { type: "refusal", category: null, explanation: "x" } });
  await assert.rejects(summarizeTranscript(args()), /안전 정책/);
  respond = () => okMessage("claude-opus-5-5", { stop_reason: "max_tokens" });
  await assert.rejects(summarizeTranscript(args()), /길이 제한에서 잘렸/);
  respond = () => okMessage("claude-opus-5-5", { content: [] });
  await assert.rejects(summarizeTranscript(args()), /답변이 비어/);
  respond = () => okMessage("claude-opus-5-5", { content: [{ type: "text", text: "그냥 말로만 답했어요" }] });
  await assert.rejects(summarizeTranscript(args()), /답변을 읽지 못했습니다/);
});

test("입력 점검: 키 없음, 빈 전사문, 너무 긴 전사문은 요청 없이 거부", async () => {
  await assert.rejects(summarizeTranscript(args({ apiKey: "" })), /API 키/);
  await assert.rejects(summarizeTranscript(args({ text: "   " })), /비어 있습니다/);
  await assert.rejects(summarizeTranscript(args({ text: "가".repeat(MAX_TRANSCRIPT_CHARS + 1) })), /너무 깁니다/);
  await assert.rejects(summarizeTranscript(args({ model: "gpt-x" })), /지원하지 않는 모델/);
  assert.equal(seen.length, 0, "잘못된 입력으로는 서버에 아무것도 보내지 않아야 함");
});

test("연결 시험: 성공/키 오류, 작은 요청", async () => {
  respond = () => okMessage("claude-haiku-5-5");
  const r = await testConnection({ apiKey: "sk-ant-TESTKEY", model: "claude-haiku-5-5", baseURL, maxRetries: 0 });
  assert.equal(r.model, "claude-haiku-5-5");
  assert.equal(seen[0].body.max_tokens, 64);
  respond = () => ({ status: 401, body: { type: "error", error: { type: "authentication_error", message: "invalid" } } });
  await assert.rejects(testConnection({ apiKey: "sk-ant-bad", baseURL, maxRetries: 0 }), /API 키가 올바르지 않/);
});

test("스키마·모델 표·비용 계산", () => {
  assert.deepEqual(AI_SCHEMA.required.slice().sort(), Object.keys(AI_SCHEMA.properties).sort(), "모든 속성이 필수여야 함");
  assert.equal(AI_SCHEMA.additionalProperties, false);
  assert.deepEqual(AI_SCHEMA.properties.category.enum, CATEGORIES);
  assert.deepEqual(MODELS.map((m) => m.id).sort(), ["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"]);
  assert.equal(DEFAULT_MODEL, "claude-haiku-5-5", "비용을 위해 가장 저렴한 모델이 기본");
  assert.equal(DEFAULT_MONTHLY_LIMIT_USD, 1);
  assert.equal(estimateUsd("claude-haiku-5-5", { input_tokens: 1_000_000, output_tokens: 1_000_000 }), 0.6);
  assert.equal(estimateUsd("없는모델", { input_tokens: 1 }), null);
  const m = buildAiMessages({ kind: "memo", who: "", base: "2026-12-03T12:18", text: " 본문 " });
  assert.ok(m.user.includes("종류: 일반 녹음") && !m.user.includes("상대방(파일명)") && m.user.endsWith("본문"));
});

test("이번 달 AI 사용액: 한국 시간 월 경계, AI 기록 없는 줄은 무시", () => {
  const kst = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h - 9, mi); // 한국 시각 → UTC ms
  const recs = [
    { ai: { usd: 0.5, at: kst(2026, 12, 1, 0, 30) } },   // 12월 1일 00:30 KST(=11월 30일 UTC) → 12월
    { ai: { usd: 0.25, at: kst(2026, 11, 30, 23, 59) } }, // 11월 → 이번 달(12월) 아님
    { ai: { usd: 0.125, at: kst(2026, 12, 20, 12, 0) } },
    { headline: "AI 안 쓴 기록" },
    { ai: { usd: 9, at: 0 } },
  ];
  assert.equal(monthSpendUsd(recs, kst(2026, 12, 6, 12, 0)), 0.625);
  assert.equal(monthSpendUsd(recs, kst(2026, 11, 30, 23, 0)), 0.25);
  assert.equal(monthSpendUsd([], Date.now()), 0);
});
