import test from "node:test";
import assert from "node:assert/strict";
import { buildIcs, fold } from "../ics.js";
import { parseCsv, buildContacts, matchContact, normName, parseVcf, parseContactsFile } from "../contacts.js";
import { buildStructuredPrompt, parseAiResult, aiEventToCandidate, formatScheduleLine, repairJson } from "../ai-result.js";
import { buildReportHtml } from "../report.js";
import { buildRecord } from "../ledger.js";
import { fmtDateTime } from "../datecalc.js";

// ---------- ICS ----------
const unfold = (s) => s.replace(/\r\n /g, "");
const NOW = new Date("2026-12-06T04:00:00Z");

test("ICS: 구조, CRLF, 시간대, 종일, 이스케이프", () => {
  const ics = buildIcs([
    { title: "계약서 확인, 강남역; 사무실", start: "2026-12-07T10:00", end: "2026-12-07T11:30", location: "강남역", details: "첫째줄\n둘째줄" },
    { title: "서류 제출", start: "2026-12-31", allDay: true },
    { title: "종료 없음", start: "2026-12-07T23:30", end: "" },
  ], NOW);
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.endsWith("END:VCALENDAR\r\n"));
  assert.ok(!/[^\r]\n/.test(ics), "모든 줄바꿈은 CRLF");
  const u = unfold(ics);
  assert.equal((u.match(/BEGIN:VEVENT/g) || []).length, 3);
  assert.ok(u.includes("TZID:Asia/Seoul") && u.includes("TZOFFSETTO:+0900"));
  assert.ok(u.includes("DTSTART;TZID=Asia/Seoul:20261207T100000"));
  assert.ok(u.includes("DTEND;TZID=Asia/Seoul:20261207T113000"));
  assert.ok(u.includes("DTSTART;VALUE=DATE:20261231") && u.includes("DTEND;VALUE=DATE:20270101"));
  assert.ok(u.includes("DTEND;TZID=Asia/Seoul:20261208T003000"), "종료 없으면 +1시간(자정 넘김)");
  assert.ok(u.includes("SUMMARY:계약서 확인\\, 강남역\\; 사무실"));
  assert.ok(u.includes("DESCRIPTION:첫째줄\\n둘째줄"));
  assert.ok(u.includes("DTSTAMP:20261206T040000Z"));
});

test("ICS: 75옥텟 접기(한글은 글자 중간에서 자르지 않음)", () => {
  const long = "SUMMARY:" + "가나다라마바사".repeat(12);
  const folded = fold(long);
  for (const line of folded.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75, line);
  assert.equal(folded.replace(/\r\n /g, ""), long);
  assert.equal(fold("SHORT"), "SHORT");
});

// ---------- 연락처 ----------
const GOOGLE_CSV = [
  '"First Name","Middle Name","Last Name","Organization Name","Phone 1 - Label","Phone 1 - Value","Phone 2 - Value"',
  '"민수","","김","가나다상사","Mobile","010-1111-2222","02-333-4444"',
  '"길동","","홍","","Mobile","+82 10-9999-8888",""',
  '"철수","","박","","Home","031-123-4567",""',
  '"영희","","박","","Mobile","010-5555-6666",""',
  '"무번호","","최","","","",""',
  '"일","","이","","Mobile","010-7777-0000",""',
].join("\n");

test("CSV 파서: 따옴표·쉼표·줄바꿈·BOM", () => {
  const rows = parseCsv('﻿a,b\r\n"x, y","He said ""hi""\nbye"\r\n');
  assert.deepEqual(rows, [["a", "b"], ["x, y", 'He said "hi"\nbye']]);
});

test("연락처: 구글 CSV에서 이름 후보·번호 읽기, 번호 없는 사람 제외", () => {
  const cs = buildContacts(parseCsv(GOOGLE_CSV));
  assert.equal(cs.length, 5);
  assert.ok(cs[0].names.includes(normName("김민수")) && cs[0].names.includes(normName("김민수가나다상사")));
  assert.deepEqual(cs[0].phones, ["010-1111-2222", "02-333-4444"]);
});

test("연락처 매칭: 정확·이름+회사·+82 번호·휴대폰 우선", () => {
  const cs = buildContacts(parseCsv(GOOGLE_CSV));
  assert.equal(matchContact("김민수가나다상사", cs).phone, "010-1111-2222");
  assert.equal(matchContact("김민수", cs).phone, "010-1111-2222");
  assert.equal(matchContact("김 민수", cs).phone, "010-1111-2222"); // 공백 무시
  assert.equal(matchContact("홍길동", cs).phone, "010-9999-8888");
});

test("연락처 매칭: 동명이인·너무 짧은 이름·없는 이름은 채우지 않음", () => {
  const cs = buildContacts(parseCsv(GOOGLE_CSV));
  assert.equal(matchContact("박", cs), null);
  assert.equal(matchContact("이", cs), null);
  assert.equal(matchContact("없는사람", cs), null);
  const dup = buildContacts(parseCsv(['"First Name","Last Name","Phone 1 - Value"', '"길동","홍","010-1111-1111"', '"길동","홍","010-2222-2222"'].join("\n")));
  assert.equal(matchContact("홍길동", dup), null, "같은 이름이 둘이면 모호하므로 null");
});

// ---------- vCard(.vcf) ----------
const qp = (s) => [...new TextEncoder().encode(s)].map((b) => "=" + b.toString(16).toUpperCase().padStart(2, "0")).join("");

test("vCard 3.0(구글/아이폰 형식): 이름·회사·번호, 줄 접기, 번호 없는 카드 제외", () => {
  const vcf = [
    "BEGIN:VCARD", "VERSION:3.0", "N:김;민수;;;", "FN:김민수", "ORG:가나다상사;영업팀", "TEL;TYPE=CELL:010-1111-2222",
    "TEL;TYPE=WORK:02-333-4444", "NOTE:아주 긴 메모는 줄이 접혀서", " 다음 줄로 이어집니다", "END:VCARD",
    "BEGIN:VCARD", "VERSION:3.0", "N:이;영희;;;", "FN:이영희", "END:VCARD", // 번호 없음
    "BEGIN:VCARD", "VERSION:3.0", "FN:박철수", "item1.TEL;type=pref:+82 10-6666-7777", "END:VCARD",
  ].join("\r\n");
  const cs = parseVcf(vcf);
  assert.equal(cs.length, 2);
  assert.deepEqual(cs[0].phones, ["010-1111-2222", "02-333-4444"]);
  assert.equal(matchContact("김민수가나다상사", cs).phone, "010-1111-2222");
  assert.equal(matchContact("박철수", cs).phone, "010-6666-7777");
  assert.equal(matchContact("이영희", cs), null);
});

test("vCard 2.1(삼성 형식): quoted-printable 한글, 소프트 줄바꿈, EUC 아닌 UTF-8", () => {
  const name = qp("김민수");
  const org = qp("가나다상사");
  const half = Math.floor(org.length / 2) - (Math.floor(org.length / 2) % 3); // 3의 배수(=XX 경계)에서 자름
  const vcf = [
    "BEGIN:VCARD", "VERSION:2.1",
    `N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:${qp("김")};${qp("민수")};;;`,
    `FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:${name}`,
    `ORG;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:${org.slice(0, half)}=`, `${org.slice(half)};`,
    "TEL;CELL:01012345678",
    "PHOTO;ENCODING=BASE64;JPEG:/9j/4AAQSkZJRgABAQ==", " AAAA=", "",
    "END:VCARD",
  ].join("\n");
  const cs = parseVcf(vcf);
  assert.equal(cs.length, 1);
  assert.equal(cs[0].display, "김민수");
  assert.ok(cs[0].names.includes(normName("김민수가나다상사")), "소프트 줄바꿈으로 나뉜 회사명을 이어 붙여야 함: " + cs[0].names);
  assert.equal(matchContact("김민수가나다상사", cs).phone, "010-1234-5678");
});

test("연락처 파일 자동 판별: vCard / CSV", () => {
  assert.equal(parseContactsFile("BEGIN:VCARD\nFN:홍길동\nTEL:01099998888\nEND:VCARD").length, 1);
  assert.equal(parseContactsFile(GOOGLE_CSV).length, 5);
  assert.deepEqual(parseContactsFile("아무 내용"), []);
});

// ---------- AI 결과 ----------
const AI_JSON = {
  headline: "간병인 배치 문의",
  summary: "요양병원 협약 문의\n비용 15만원",
  todo: ["견적서 보내기 (본인 / 금요일)", "- 서류 확인"],
  events: [
    { title: "계약서 확인", date: "2026-12-04", start: "10:00", end: "11:00", location: "강남역", certain: true },
    { title: "서류 제출", date: "2026-12-11", start: "", end: "", location: "", certain: false },
    { title: "잘못된 날짜", date: "2026-02-30", start: "10:00" },
    { title: "날짜 없음", date: "" },
  ],
  category: "업무", person: "김민수", phone: "01011112222", uncertain: ["이름이 불확실", "금액 확인"],
};

test("AI 결과: 순수 JSON", () => {
  const r = parseAiResult(JSON.stringify(AI_JSON));
  assert.equal(r.headline, "간병인 배치 문의");
  assert.equal(r.todo, "- 견적서 보내기 (본인 / 금요일)\n- 서류 확인");
  assert.equal(r.events.length, 2, "잘못된 날짜와 날짜 없음은 버린다");
  assert.equal(r.phone, "010-1111-2222");
  assert.equal(r.memo, "[확인 필요] 이름이 불확실 / 금액 확인");
  assert.equal(r.schedule.split("\n")[0], "2026-12-04(금) 10:00~11:00 계약서 확인 @강남역");
  assert.ok(r.schedule.split("\n")[1].endsWith("종일 서류 제출 (확인 필요)"));
});

test("AI 결과: 코드 블록과 앞뒤 설명이 섞여도 읽음", () => {
  const r = parseAiResult("네, 정리했습니다.\n```json\n" + JSON.stringify(AI_JSON, null, 2) + "\n```\n도움이 되길 바랍니다.");
  assert.equal(r.category, "업무");
});

test("AI 결과: 끝 쉼표·주석·스마트 따옴표·문자열 안 줄바꿈 자동 보정", () => {
  const messy = `여기 있습니다:
{
  // 한 줄 요약
  "headline": “계약서 확인”,
  "summary": "첫 줄
둘째 줄, 쉼표와 // 슬래시는 문자열 안이라 유지",
  "todo": ["견적서 보내기",],   /* 담당 */
  "events": [
    {"title": "미팅", "date": "2026-12-04", "start": "10:00", "end": "", "location": "강남역", "certain": true,},
  ],
  "category": "업무", "person": "", "phone": "", "uncertain": [],
}`;
  const r = parseAiResult(messy);
  assert.equal(r.headline, "계약서 확인");
  assert.equal(r.summary, "첫 줄\n둘째 줄, 쉼표와 // 슬래시는 문자열 안이라 유지");
  assert.equal(r.todo, "- 견적서 보내기");
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].location, "강남역");
  // 정상 JSON은 그대로(보정이 문자열 내용을 바꾸지 않음)
  assert.equal(repairJson('{"a":"x, // y /* z */"}'), '{"a":"x, // y /* z */"}');
});

test("AI 결과: 깨진 입력은 안내 문구와 함께 거부", () => {
  assert.throws(() => parseAiResult("그냥 문장입니다"), /JSON을 찾지 못했습니다/);
  assert.throws(() => parseAiResult('{"headline": "끊김'), /JSON을 찾지 못했습니다|깨져/);
  assert.throws(() => parseAiResult('{"headline": 안녕}'), /깨져/);
});

test("AI 결과: 필드가 빠졌거나 형식이 달라도 안전", () => {
  const r = parseAiResult('{"headline":"a","todo":"한 줄 문자열","events":"없음","phone":"12"}');
  assert.equal(r.todo, "- 한 줄 문자열");
  assert.deepEqual(r.events, []);
  assert.equal(r.phone, "");
  assert.equal(r.schedule, "");
});

test("AI 일정 → 일정 카드 데이터", () => {
  const r = parseAiResult(JSON.stringify(AI_JSON));
  const a = aiEventToCandidate(r.events[0]);
  assert.equal(fmtDateTime(a.start), "2026-12-04T10:00");
  assert.equal(fmtDateTime(a.end), "2026-12-04T11:00");
  assert.equal(a.confidence, "high");
  const b = aiEventToCandidate(r.events[1]);
  assert.equal(b.allDay, true);
  assert.equal(b.confidence, "low");
  const c = aiEventToCandidate({ title: "x", date: "2026-12-04", start: "23:30", end: "", location: "", certain: true });
  assert.equal(fmtDateTime(c.end), "2026-12-05T00:30");
});

test("구조화 프롬프트: 기준 일시·스키마·전사문 포함", () => {
  const p = buildStructuredPrompt({ kind: "call", who: "홍길동", base: "2026-12-03T12:18", text: "전사문 본문" });
  for (const s of ["2026-12-03 12:18", "상대방: 홍길동", '"headline"', '"events"', '"uncertain"', "JSON 하나만", "[전사문]\n전사문 본문"]) assert.ok(p.includes(s), s);
});

// ---------- 보고서 ----------
test("보고서 HTML: 구조·이스케이프·빈 요약", () => {
  const r1 = { ...buildRecord({ name: "통화 홍길동_261203_121830.m4a", durationSec: 271 }), headline: "<b>문의</b> & 확인", summary: "줄1\n줄2" };
  const r2 = buildRecord({ name: "통화 010-1234-5678_261124_122155.m4a", durationSec: 65 });
  const html = buildReportHtml([r1, r2], { generatedAt: "2026-12-06" });
  assert.ok(html.includes("2건"));
  assert.ok(html.includes("2026-12-03(목) 12:18 · 4분 31초"));
  assert.ok(html.includes("&lt;b&gt;문의&lt;/b&gt; &amp; 확인") && !html.includes("<b>문의"));
  assert.ok(html.includes("010-1234-5678"));
  assert.ok(html.includes("요약이 아직 없습니다"));
});
