import test from "node:test";
import assert from "node:assert/strict";
import { parseSchedules } from "../parse-schedule.js";
import { buildGcalUrl } from "../gcal.js";
import { maskSensitive } from "../mask.js";
import { parseRecordingFilename } from "../filename.js";
import { fmtDateTime, fmtDate, weekday } from "../datecalc.js";

const SUN = { y: 2026, mo: 12, d: 6, hh: 10, mi: 0 }; // 2026-12-06 일요일
const one = (text, base = SUN) => parseSchedules(text, base);
const startOf = (r) => fmtDateTime(r.start);

test("기준일 요일 확인", () => assert.equal(weekday(SUN), 0));

test("내일 오전 10시", () => {
  const [r] = one("내일 오전 10시에 방문하겠습니다.");
  assert.equal(startOf(r), "2026-12-07T10:00");
  assert.equal(fmtDateTime(r.end), "2026-12-07T11:00");
  assert.equal(r.confidence, "high");
});

test("모레 오후 2시 반", () => {
  const [r] = one("모레 오후 2시 반에 만나요.");
  assert.equal(startOf(r), "2026-12-08T14:30");
});

test("다음 주 화요일 9시 (월요일 시작 주, 오전/오후 없음 → low)", () => {
  const [r] = one("다음 주 화요일 9시에 회의합시다.");
  assert.equal(startOf(r), "2026-12-08T09:00");
  assert.equal(r.confidence, "low");
});

test("요일만: 기준일 이후 가장 가까운 날", () => {
  const [r] = one("금요일 오후 3시에 보자.");
  assert.equal(startOf(r), "2026-12-11T15:00");
});

test("N월 N일 저녁 7시, 연도 넘김", () => {
  assert.equal(startOf(one("12월 25일 저녁 7시에 모임이 있어요.")[0]), "2026-12-25T19:00");
  assert.equal(startOf(one("1월 3일 오전 11시에 오세요.")[0]), "2027-01-03T11:00");
});

test("N일: 이미 지났으면 다음 달", () => {
  assert.equal(fmtDate(one("3일 오후 2시에 방문합니다.")[0].date), "2027-01-03");
  assert.equal(fmtDate(one("20일 오후 2시에 방문합니다.")[0].date), "2026-12-20");
});

test("N일 뒤, 다음 달", () => {
  assert.equal(fmtDate(one("3일 후 오전 9시에 연락드릴게요.")[0].date), "2026-12-09");
  assert.equal(fmtDate(one("다음 달 5일 오전 10시에 계약해요.")[0].date), "2027-01-05");
});

test("오후 3시쯤은 low", () => {
  const [r] = one("내일 오후 3시쯤 갈게요.");
  assert.equal(startOf(r), "2026-12-07T15:00");
  assert.equal(r.confidence, "low");
});

test("내일 아침은 9시 가정 + low", () => {
  const [r] = one("내일 아침에 전화할게요.");
  assert.equal(startOf(r), "2026-12-07T09:00");
  assert.equal(r.confidence, "low");
});

test("종료 시각: 2시부터 4시까지", () => {
  const [r] = one("내일 2시부터 4시까지 교육이 있어요.");
  assert.equal(startOf(r), "2026-12-07T14:00");
  assert.equal(fmtDateTime(r.end), "2026-12-07T16:00");
});

test("한글 수사: 열두 시, 세 시 반", () => {
  assert.equal(startOf(one("내일 낮 열두 시에 점심 약속이 있어요.")[0]), "2026-12-07T12:00");
  assert.equal(startOf(one("내일 오후 세 시 반에 오세요.")[0]), "2026-12-07T15:30");
});

test("날짜 없이 시각만 → 기준일 + low", () => {
  const [r] = one("오후 5시에 도착합니다.");
  assert.equal(startOf(r), "2026-12-06T17:00");
  assert.equal(r.confidence, "low");
});

test("시각 없이 날짜만 → 종일", () => {
  const [r] = one("모레 제출해야 해요.");
  assert.equal(r.allDay, true);
  assert.equal(fmtDate(r.date), "2026-12-08");
});

test("소음 문장은 무시: 세 시간, 3일간, 일요일 등", () => {
  assert.equal(one("회의가 세 시간 걸렸어요.").length, 0);
  assert.equal(one("3일간 휴가였습니다.").length, 0);
  assert.equal(one("그냥 안부 전화였어요.").length, 0);
});

test("자정 직후 통화는 오늘/내일 low", () => {
  const [r] = one("내일 오전 10시에 봐요.", { y: 2026, mo: 12, d: 7, hh: 0, mi: 10 });
  assert.equal(r.confidence, "low");
});

test("월말·연말 경계", () => {
  assert.equal(startOf(one("내일 오전 10시에 봐요.", { y: 2026, mo: 12, d: 31, hh: 18, mi: 0 })[0]), "2027-01-01T10:00");
  assert.equal(startOf(one("모레 오전 10시에 봐요.", { y: 2028, mo: 2, d: 28, hh: 18, mi: 0 })[0]), "2028-03-01T10:00"); // 2028 윤년: 2/29 다음 3/1
  // 2월에는 31일이 없으므로 '다음 달 31일'은 후보로 만들지 않는다
  assert.equal(one("다음 달 31일 오전 10시에 봐요.", { y: 2026, mo: 1, d: 31, hh: 9, mi: 0 }).filter((r) => r.date.mo === 2).length, 0);
});

test("요일 오인식(실제 tiny 모델 출력): 다음 주 월요일로 두고 low", () => {
  const rs = one("네 알겠습니다. 내일 오전 10시의 강남역 3부실에서 계약서 확인하기로 했어요. 다음 주 하여일 오후 2시 반의 병원 계약이 있습니다.");
  assert.equal(rs.length, 2);
  assert.equal(startOf(rs[0]), "2026-12-07T10:00");
  assert.ok(!rs[0].title.startsWith("의"));
  assert.equal(startOf(rs[1]), "2026-12-07T14:30"); // 다음 주(월요일 12/7)
  assert.equal(rs[1].confidence, "low");
});

test("정상 인식(실제 small 모델 출력)", () => {
  const rs = one("네 알겠습니다. 내일 오전 10시에 강남역 사무실에서 계약서 확인하기로 했어요. 다음 주 화요일 오후 2시 반의 병원 예약이 있습니다.");
  assert.equal(startOf(rs[0]), "2026-12-07T10:00");
  assert.equal(rs[0].location, "강남역 사무실");
  assert.equal(startOf(rs[1]), "2026-12-08T14:30");
  assert.equal(rs[1].confidence, "high");
});

test("실제 통화 문장: '내일이라도'는 요청·가정 → low, 날짜만이라 종일, 제목 정리", () => {
  const base = { y: 2026, mo: 12, d: 3, hh: 12, mi: 18 };
  const [r] = one("근데 사람은 바로 그날부터 나 내일이라도 간병인을 넣어달라 했다", base);
  assert.equal(fmtDate(r.date), "2026-12-04");
  assert.equal(r.allDay, true);
  assert.equal(r.confidence, "low");
  assert.ok(r.notes.some((n) => n.includes("라도")));
  assert.ok(!/^라도/.test(r.title), r.title);
});

test("날짜만 있는 후보는 항상 low", () => {
  const [r] = one("모레 제출해야 해요.");
  assert.equal(r.confidence, "low");
});

test("깨진 전사 판별: 실제 폰 WebGPU 출력('!!!…')은 깨짐, 정상 문장은 정상", async () => {
  const { isGarbage } = await import("../quality.js");
  assert.equal(isGarbage("!".repeat(1000), 270), true);
  assert.equal(isGarbage("! ".repeat(300), 270), true);
  assert.equal(isGarbage("", 270), true); // 긴 녹음이 통째로 빈 경우
  assert.equal(isGarbage("", 5), false); // 짧은 무음은 정상
  assert.equal(isGarbage("네 알겠습니다", 5), false); // 짧은 결과는 판단하지 않음
  assert.equal(isGarbage("가능협회의 요양병원에서 그게 그 숫자를 갖고 요양병원하고 협의 악을 해야죠.", 60), false);
});

test("여러 문장에서 중복 제거", () => {
  const rs = one("내일 오전 10시에 갈게요. 내일 오전 10시 맞죠? 모레 오후 2시에도 봐요.");
  assert.equal(rs.length, 2);
});

test("캘린더 링크: 시간/종일/길이 제한", () => {
  const u = buildGcalUrl({ title: "방문", start: "2026-12-07T10:00", end: "2026-12-07T11:00", details: "가".repeat(500) });
  assert.ok(u.includes("dates=20261207T100000/20261207T110000"));
  assert.ok(u.includes("ctz=Asia%2FSeoul"));
  assert.ok(u.length <= 1800, `길이 ${u.length}`);
  const a = buildGcalUrl({ title: "제출", start: "2026-12-31", allDay: true });
  assert.ok(a.includes("dates=20261231/20270101"));
});

test("마스킹: 전화·계좌만, 날짜·금액·호수는 유지", () => {
  const s = "연락처 010-1234-5678, 01012345678, 033-123-4567, 계좌 110-123-456789, 2026-12-06 오후 2시, 3,500,000원, 101동 1203호, 32평";
  const m = maskSensitive(s);
  assert.equal((m.match(/\[전화번호\]/g) || []).length, 3);
  assert.ok(m.includes("[계좌번호]"));
  for (const keep of ["2026-12-06", "3,500,000원", "101동 1203호", "32평"]) assert.ok(m.includes(keep), keep);
});

test("파일명: 실제 삼성 형식 '통화 {이름}_YYMMDD_HHmmss' ('녹음' 없음)", () => {
  const r = parseRecordingFilename("통화 홍길동상사_261203_121830.m4a");
  assert.equal(r.kind, "call");
  assert.equal(r.who, "홍길동상사");
  assert.equal(fmtDateTime({ ...r.dt }), "2026-12-03T12:18");
  assert.equal(parseRecordingFilename("통화 010-1234-5678_261203_121830.m4a").who, "010-1234-5678");
  assert.equal(parseRecordingFilename("통화상담 메모_261203_121830.m4a").kind, "memo"); // '통화'로 시작해도 단어가 붙으면 통화 아님
});

test("파일명: 통화/일반 구분", () => {
  assert.equal(parseRecordingFilename("통화 녹음 홍길동_241206_153000.m4a").kind, "call");
  assert.equal(parseRecordingFilename("Voice 241206_153000.m4a").kind, "memo");
  assert.equal(parseRecordingFilename("음성 녹음 12.m4a").dt, null);
});
