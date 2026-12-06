// 일정 목록 → .ics 파일(한 번에 여러 일정을 구글 캘린더 등에 가져오기). Asia/Seoul 고정.
import { addDays, addMinutes, fmtDate, parseInputValue } from "./datecalc.js";

const CRLF = "\r\n";
const enc = new TextEncoder();

const esc = (s) =>
  String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

// RFC 5545: 한 줄은 75옥텟 이내, 넘으면 CRLF+공백으로 이어 쓴다(한글은 글자당 3옥텟이라 글자 단위로 자른다).
export function fold(line) {
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > 75) { out.push(cur); cur = " "; bytes = 1; }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join(CRLF);
}

const dt = (s) => s.replace(/[-:]/g, "") + "00"; // 2026-12-07T10:00 → 20261207T100000
const d = (s) => s.slice(0, 10).replace(/-/g, "");
const fmtDateTimeLocal = (p) => `${fmtDate(p)}T${String(p.hh).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;

// events: [{title, start:"YYYY-MM-DDTHH:mm", end, allDay, location, details}]
export function buildIcs(events, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//call-notes//KO", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VTIMEZONE", "TZID:Asia/Seoul", "BEGIN:STANDARD", "DTSTART:19700101T000000",
    "TZOFFSETFROM:+0900", "TZOFFSETTO:+0900", "TZNAME:KST", "END:STANDARD", "END:VTIMEZONE",
  ];
  events.forEach((ev, i) => {
    const s = parseInputValue(ev.start);
    lines.push("BEGIN:VEVENT", `UID:${d(ev.start)}-${i}-${stamp}@call-notes`, `DTSTAMP:${stamp}`);
    if (ev.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${d(ev.start)}`, `DTEND;VALUE=DATE:${fmtDate(addDays(s, 1)).replace(/-/g, "")}`);
    } else {
      const end = ev.end && ev.end > ev.start ? ev.end : fmtDateTimeLocal(addMinutes(s, 60));
      lines.push(`DTSTART;TZID=Asia/Seoul:${dt(ev.start)}`, `DTEND;TZID=Asia/Seoul:${dt(end)}`);
    }
    lines.push(`SUMMARY:${esc(ev.title || "일정")}`);
    if (ev.location) lines.push(`LOCATION:${esc(ev.location)}`);
    if (ev.details) lines.push(`DESCRIPTION:${esc(ev.details)}`);
    lines.push("END:VEVENT");
  });
  lines.push("END:VCALENDAR");
  return lines.map(fold).join(CRLF) + CRLF;
}
