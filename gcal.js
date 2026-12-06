// 구글 캘린더 "일정 만들기" 링크 생성 (action=TEMPLATE, 로그인·API 불필요)
import { addDays, fmtDate, parseInputValue } from "./datecalc.js";

const MAX_URL = 1800; // 공식 한도는 확인하지 못해 보수적으로 잡았다. 한글은 인코딩 시 글자당 약 9자로 늘어난다.
const compactDate = (s) => s.replace(/-/g, "");
const compactDateTime = (s) => s.replace(/[-:]/g, "") + "00"; // 2026-12-07T10:00 → 20261207T100000

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();

// start/end: "YYYY-MM-DDTHH:mm" (allDay면 날짜 부분만 사용)
export function buildGcalUrl({ title, start, end, allDay, details = "", location = "" }) {
  let dates;
  if (allDay) {
    const s = parseInputValue(start);
    dates = `${compactDate(fmtDate(s))}/${compactDate(fmtDate(addDays(s, 1)))}`;
  } else {
    dates = `${compactDateTime(start)}/${compactDateTime(end || start)}`;
  }
  const enc = encodeURIComponent;
  const t = clean(title).slice(0, 60) || "일정";
  const loc = clean(location).slice(0, 60);
  let det = clean(details).slice(0, 150);
  const make = (d) =>
    `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${enc(t)}&dates=${dates}` +
    `&details=${enc(d)}${loc ? `&location=${enc(loc)}` : ""}&ctz=Asia%2FSeoul`;
  let url = make(det);
  while (url.length > MAX_URL && det.length > 0) {
    det = det.slice(0, Math.max(0, det.length - 20));
    url = make(det);
  }
  return url;
}
