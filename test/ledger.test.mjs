import test from "node:test";
import assert from "node:assert/strict";
import { buildRecord, formatPhone, fmtDuration, weekdayLabel, parseBackup, toBackup, sortRecords } from "../ledger.js";
import { toCsv, toRows, crc32 } from "../export.js";

test("요일: 알려진 날짜", () => {
  assert.equal(weekdayLabel("2026-12-03"), "목");
  assert.equal(weekdayLabel("2026-11-24"), "화");
  assert.equal(weekdayLabel("2026-12-06"), "일");
  assert.equal(weekdayLabel("2028-02-29"), "화"); // 윤일
  assert.equal(weekdayLabel(""), "");
});

test("전화번호 서식", () => {
  assert.equal(formatPhone("01012345678"), "010-1234-5678");
  assert.equal(formatPhone("010-1234-5678"), "010-1234-5678");
  assert.equal(formatPhone("0212345678"), "02-1234-5678");
  assert.equal(formatPhone("0331234567"), "033-123-4567");
  assert.equal(formatPhone("022345678"), "02-234-5678");
  assert.equal(formatPhone("+82 10-9999-8888"), "010-9999-8888");
  assert.equal(formatPhone("+821099998888"), "010-9999-8888");
  assert.equal(formatPhone("+82 2-123-4567"), "02-123-4567");
  assert.equal(formatPhone("1588-1234"), "1588-1234"); // 대표번호 등 형식 모르면 그대로
  assert.equal(formatPhone(""), "");
});

test("통화 길이 표기", () => {
  assert.equal(fmtDuration(271.4), "4분 31초");
  assert.equal(fmtDuration(59.6), "1분 0초");
  assert.equal(fmtDuration(5), "5초");
  assert.equal(fmtDuration(3725), "1시간 2분 5초");
  assert.equal(fmtDuration(null), "");
});

test("기록 만들기: 이름형 파일명 (실제 삼성 형식)", () => {
  const r = buildRecord({ name: "통화 홍길동상사_261203_121830.m4a", durationSec: 271.4, size: 7 });
  assert.deepEqual([r.kind, r.date, r.time, r.name, r.phone, r.durationSec, r.dateFrom], ["call", "2026-12-03", "12:18", "홍길동상사", "", 271, "filename"]);
  assert.equal(r.key, "통화 홍길동상사_261203_121830.m4a");
});

test("기록 만들기: 번호형 파일명 → 이름 비고 번호 채움", () => {
  const r = buildRecord({ name: "통화 010-1234-5678_261124_122155.m4a" });
  assert.deepEqual([r.name, r.phone, r.date, r.time], ["", "010-1234-5678", "2026-11-24", "12:21"]);
  const r2 = buildRecord({ name: "통화 01012345678_261124_122155.m4a" });
  assert.equal(r2.phone, "010-1234-5678");
});

test("기록 만들기: 이름에 숫자가 섞여도 번호로 오인하지 않음", () => {
  const r = buildRecord({ name: "통화 김부장2팀_261124_122155.m4a" });
  assert.deepEqual([r.name, r.phone], ["김부장2팀", ""]);
});

test("기록 만들기: 날짜를 못 읽으면 수정일(KST) 사용 + 표시", () => {
  const r = buildRecord({ name: "음성 녹음 12.m4a", lastModified: Date.UTC(2026, 11, 3, 3, 18) }); // KST 12:18
  assert.deepEqual([r.kind, r.date, r.time, r.dateFrom], ["memo", "2026-12-03", "12:18", "modified"]);
});

test("정렬: 최신순", () => {
  const l = sortRecords([{ date: "2026-11-24", time: "12:21" }, { date: "2026-12-03", time: "09:00" }, { date: "2026-12-03", time: "12:18" }]);
  assert.deepEqual(l.map((r) => `${r.date} ${r.time}`), ["2026-12-03 12:18", "2026-12-03 09:00", "2026-11-24 12:21"]);
});

test("CSV: BOM, 따옴표·쉼표·줄바꿈 이스케이프", () => {
  const r = { ...buildRecord({ name: "통화 가나다_261203_121830.m4a", durationSec: 60 }), summary: '그는 "좋다"고 했다, 그리고\n떠났다' };
  const csv = toCsv([r]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes('"그는 ""좋다""고 했다, 그리고\n떠났다"'));
  assert.deepEqual(toRows([r])[0].slice(0, 4), ["날짜", "상대방", "요일", "시작시각"]);
  assert.equal(toRows([r])[1][2], "목");
  assert.equal(toRows([r])[1][1], "가나다");
});

test("crc32 표준 값", () => assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926));

test("백업: 왕복, 잘못된 파일 거부", () => {
  const recs = [buildRecord({ name: "통화 가나다_261203_121830.m4a" })];
  const back = parseBackup(toBackup(recs));
  assert.equal(back.records.length, 1);
  assert.equal(back.records[0].key, recs[0].key);
  assert.throws(() => parseBackup("not json"), /JSON/);
  assert.throws(() => parseBackup(JSON.stringify({ app: "other", records: [] })), /백업 파일이 아닙니다/);
  assert.equal(parseBackup(JSON.stringify({ app: "call-notes", records: [{ key: "a", date: "2026-01-01" }, { x: 1 }] })).skipped, 1);
});
