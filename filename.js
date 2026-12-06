// 녹음 파일명에서 종류(통화/일반 녹음), 상대방, 녹음 시작 일시를 읽는다.
// 통화: "통화 녹음 홍길동_241206_153000.m4a", "통화 녹음 010-1234-5678_261206_091500.m4a"
// 일반: "음성 녹음 12.m4a", "Voice 241206_153000.m4a", "20241206_153000.m4a" 등
// 실제 파일명으로 검증되지 않았으므로 일시를 못 읽으면 dt=null로 돌려주고 호출 쪽에서 수동 입력으로 넘긴다.

const pad = (n) => String(n).padStart(2, "0");
const PHONE = /(?<!\d)0\d{1,2}-?\d{3,4}-?\d{4}(?!\d)/;
const DATE_TIME = /(?<!\d)(\d{8}|\d{6})[_\s-](\d{6})(?!\d)/;

export function parseRecordingFilename(name) {
  const base = name.replace(/\.[^.]+$/, "");
  // 실제 삼성 파일명은 "통화 {상대방}_YYMMDD_HHmmss" 형태("녹음" 없음)이므로 둘 다 통화로 본다.
  const CALL_PREFIX = /^통화(?:\s*녹음)?(?:\s+|$)/;
  const kind = CALL_PREFIX.test(base) || PHONE.test(base) ? "call" : "memo";

  let dt = null;
  const m = base.match(DATE_TIME);
  if (m) {
    const [, ymd, hms] = m;
    const long = ymd.length === 8;
    const y = long ? Number(ymd.slice(0, 4)) : 2000 + Number(ymd.slice(0, 2));
    const o = long ? 4 : 2;
    const mo = Number(ymd.slice(o, o + 2));
    const d = Number(ymd.slice(o + 2, o + 4));
    const hh = Number(hms.slice(0, 2));
    const mi = Number(hms.slice(2, 4));
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && hh <= 23 && mi <= 59) dt = { y, mo, d, hh, mi };
  }

  let who = "";
  if (kind === "call") {
    who = base.replace(CALL_PREFIX, "").replace(DATE_TIME, "").replace(/[_\s-]+$/g, "").trim();
  }
  return { kind, who, dt };
}

// datetime-local 입력값("YYYY-MM-DDTHH:mm") 형식으로 변환
export function toInputValue({ y, mo, d, hh, mi }) {
  return `${y}-${pad(mo)}-${pad(d)}T${pad(hh)}:${pad(mi)}`;
}

// lastModified(ms)를 Asia/Seoul 기준 정수 부분으로 분해
export function partsFromTimestamp(ms) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, hh: +p.hour, mi: +p.minute };
}
