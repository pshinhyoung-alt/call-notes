// 대장용 구조화 프롬프트(AI에게 JSON으로 답하게 함)와 AI 답변 읽기.
import { addMinutes, daysInMonth, fmtDate, parseInputValue } from "./datecalc.js";
import { formatPhone, weekdayLabel } from "./ledger.js";

const KIND_LABEL = { call: "통화 녹음", memo: "일반 녹음" };
const pad = (n) => String(n).padStart(2, "0");

export function buildStructuredPrompt({ kind, who, base, text }) {
  return [
    `다음은 ${KIND_LABEL[kind] || KIND_LABEL.memo}을 음성 인식으로 글자로 옮긴 내용입니다. 오인식이 섞여 있을 수 있으니 문맥으로 판단하되, 추측한 부분은 "uncertain"에 적어 주세요.`,
    "",
    `- 기준 일시(녹음 시작): ${base.replace("T", " ")} (한국 시간). "내일", "다음 주 화요일" 같은 표현은 이 일시를 기준으로 실제 날짜(YYYY-MM-DD)로 바꿔 주세요.`,
    who ? `- 상대방: ${who}` : null,
    "",
    "아래 JSON 형식으로만 답해 주세요. 설명 문장은 쓰지 말고 JSON 하나만 출력하세요. 모르는 값은 빈 문자열이나 빈 배열로 두고, 없는 내용을 지어내지 마세요.",
    "{",
    '  "headline": "한 줄 요약 (40자 이내)",',
    '  "summary": "핵심 내용 3~6줄 (줄바꿈은 \\n)",',
    '  "todo": ["할 일 (담당 / 기한)"],',
    '  "events": [{"title": "일정 제목", "date": "YYYY-MM-DD", "start": "HH:mm 또는 빈 문자열", "end": "HH:mm 또는 빈 문자열", "location": "", "certain": true}],',
    '  "category": "업무, 병원, 계약, 가족, 기타 중 하나",',
    '  "person": "상대방 이름 (모르면 빈 문자열)",',
    '  "phone": "통화 중 언급된 상대방 전화번호 (없으면 빈 문자열)",',
    '  "uncertain": ["전사 오류로 의심되는 부분이나 확인이 필요한 내용"]',
    "}",
    '일정(events)은 실제로 약속·예약·마감처럼 정해진 것만 넣고, "~했으면 좋겠다" 같은 가정이나 요청은 넣지 마세요. 날짜나 시각이 확실하지 않으면 "certain"을 false로 하세요.',
    "",
    "[전사문]",
    text.trim(),
  ].filter((l) => l !== null).join("\n");
}

const str = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());
const lines = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : str(v) ? [str(v)] : []);

function normTime(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(str(t));
  if (!m) return "";
  const h = +m[1], mi = +m[2];
  return h > 23 || mi > 59 ? "" : `${pad(h)}:${m[2]}`;
}

function validDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(s));
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

// AI가 자주 내는 사소한 JSON 오류를 고친다: 끝 쉼표, // 및 /* */ 주석, 스마트 따옴표(“ ”). 문자열 안의 내용은 건드리지 않는다.
export function repairJson(src) {
  let out = "";
  let inStr = false, esc = false, curlyOpen = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (esc) { out += c; esc = false; continue; }
      if (c === "\\") { out += c; esc = true; continue; }
      if (c === '"' || (curlyOpen && (c === "”" || c === "“"))) { inStr = false; out += '"'; continue; }
      if (c === "\n") { out += "\\n"; continue; } // 문자열 안 줄바꿈
      out += c;
      continue;
    }
    if (c === '"' || c === "“" || c === "”") { inStr = true; curlyOpen = c !== '"'; out += '"'; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? src.length : e + 1; continue; }
    if (c === ",") {
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] === "}" || src[j] === "]") continue; // 끝 쉼표 제거
    }
    out += c;
  }
  return out;
}

// 코드 블록(```json)이나 앞뒤 설명이 섞여 있어도 첫 JSON 객체를 찾아 읽는다.
export function parseAiResult(text) {
  const raw = String(text || "").replace(/```(?:json)?/gi, "");
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("JSON을 찾지 못했습니다. AI에게 '위 형식의 JSON만 출력해 줘'라고 다시 요청해 보세요.");
  const slice = raw.slice(a, b + 1);
  let data;
  try { data = JSON.parse(slice); }
  catch {
    try { data = JSON.parse(repairJson(slice)); }
    catch { throw new Error("JSON 형식이 깨져 있습니다. AI의 답변 전체를 다시 복사해 붙여넣거나, AI에게 JSON을 다시 출력해 달라고 하세요."); }
  }

  const events = (Array.isArray(data.events) ? data.events : [])
    .filter((e) => e && validDate(e.date))
    .map((e) => ({
      title: str(e.title) || "일정",
      date: str(e.date),
      start: normTime(e.start),
      end: normTime(e.end),
      location: str(e.location),
      certain: e.certain === true,
    }));
  const todo = lines(data.todo);
  const uncertain = lines(data.uncertain);
  const phone = str(data.phone);
  return {
    headline: str(data.headline),
    summary: str(data.summary),
    todo: todo.map((t) => `- ${t.replace(/^-\s*/, "")}`).join("\n"),
    schedule: events.map(formatScheduleLine).join("\n"),
    category: str(data.category),
    memo: uncertain.length ? `[확인 필요] ${uncertain.join(" / ")}` : "",
    person: str(data.person),
    phone: phone.replace(/\D/g, "").length >= 8 ? formatPhone(phone) : "",
    events,
  };
}

export function formatScheduleLine(e) {
  const when = e.start ? `${e.date}(${weekdayLabel(e.date)}) ${e.start}${e.end ? "~" + e.end : ""}` : `${e.date}(${weekdayLabel(e.date)}) 종일`;
  return `${when} ${e.title}${e.location ? " @" + e.location : ""}${e.certain ? "" : " (확인 필요)"}`;
}

// AI 일정 → 일정 카드(parseSchedules 결과와 같은 모양)
export function aiEventToCandidate(e) {
  const dp = parseInputValue(e.date);
  const date = { y: dp.y, mo: dp.mo, d: dp.d };
  let start = null, end = null;
  if (e.start) {
    const [hh, mi] = e.start.split(":").map(Number);
    start = { ...date, hh, mi };
    if (e.end) { const [eh, em] = e.end.split(":").map(Number); end = { ...date, hh: eh, mi: em }; }
    if (!end || fmtDate(end) + e.end <= fmtDate(start) + e.start) end = addMinutes(start, 60);
  }
  return {
    title: e.title, date, start, end, allDay: !e.start, location: e.location, source: `AI 정리: ${formatScheduleLine(e)}`,
    confidence: e.certain && e.start ? "high" : "low",
    notes: [e.certain ? "" : "AI가 확실하지 않다고 표시한 일정입니다.", e.start ? "" : "시각이 없어 종일 일정으로 두었습니다."].filter(Boolean),
  };
}
