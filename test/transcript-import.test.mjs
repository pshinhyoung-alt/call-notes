import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseTranscriptFile, findLedgerKey, resolveKey } from "../transcript-import.js";

const FIXTURE = readFileSync(new URL("./fixtures/pc-sample.md", import.meta.url), "utf8"); // PC 도구(파이썬)가 만든 것과 같은 파일
const BODY = "내일 오전 10시에 강남역에서 계약서 확인하기로 했어요. 견적서는 금요일까지 보내주세요.";

test("PC 도구가 만든 .md 읽기(파이썬 시험과 같은 파일)", () => {
  const p = parseTranscriptFile("통화 홍길동상사_261203_121830.md", FIXTURE);
  assert.deepEqual(
    [p.key, p.hasHeader, p.text, p.duration, p.base, p.baseFrom, p.kind, p.who],
    ["통화 홍길동상사_261203_121830.m4a", true, BODY, 271, "2026-12-03T12:18", "파일 안의 기준 일시", "call", "홍길동상사"],
  );
});

test("파일 이름이 달라도 머리말의 원래 녹음 이름을 쓴다", () => {
  assert.equal(parseTranscriptFile("아무이름.md", FIXTURE).key, "통화 홍길동상사_261203_121830.m4a");
});

test("CRLF·BOM이 섞여도 같은 결과(윈도우 메모장으로 저장한 경우)", () => {
  const messy = "﻿" + FIXTURE.replace(/\n/g, "\r\n");
  assert.deepEqual(parseTranscriptFile("x.md", messy), parseTranscriptFile("x.md", FIXTURE));
});

test("머리말 없는 .txt: 이름에서 일시·상대방, 길이는 모름", () => {
  const p = parseTranscriptFile("통화 홍길동_261203_121830.txt", `  ${BODY}\n`);
  assert.deepEqual(
    [p.key, p.hasHeader, p.text, p.duration, p.base, p.baseFrom, p.kind, p.who],
    ["통화 홍길동_261203_121830", false, BODY, null, "2026-12-03T12:18", "파일 이름", "call", "홍길동"],
  );
});

test("날짜 없는 이름·머리말도 없으면 수정일(한국 시간)", () => {
  const p = parseTranscriptFile("메모.txt", "본문", Date.UTC(2026, 11, 3, 3, 18)); // 한국 12:18
  assert.deepEqual([p.base, p.baseFrom, p.kind], ["2026-12-03T12:18", "파일 수정일(확인 필요)", "memo"]);
});

test("'## 전사문' 제목이 없으면 머리말 줄만 빼고 본문", () => {
  const p = parseTranscriptFile("a.md", "# 통화 녹음 - 홍길동\n\n- 파일: a.m4a\n- 기준 일시: 2026-01-02 03:04\n- 길이: 1분 2초\n\n본문입니다.\n");
  assert.deepEqual([p.text, p.duration, p.base], ["본문입니다.", 62, "2026-01-02T03:04"]);
});

test("본문 안에 '## 전사문' 같은 글이 있어도 첫 제목 뒤를 전부 본문으로", () => {
  const p = parseTranscriptFile("a.md", "- 파일: a.m4a\n\n## 전사문\n\n앞부분\n## 전사문 요약이라는 말\n뒷부분\n");
  assert.equal(p.text, "앞부분\n## 전사문 요약이라는 말\n뒷부분");
});

test("길이 표기: 시간·분·초, 초만, 없음/이상한 값", () => {
  const dur = (s) => parseTranscriptFile("a.md", `- 파일: a.m4a\n- 길이: ${s}\n\n## 전사문\n\n본문`).duration;
  assert.equal(dur("1시간 2분 3초"), 3723);
  assert.equal(dur("45초"), 45);
  assert.equal(dur("4분 31초"), 271);
  assert.equal(dur("모름"), null);
  assert.equal(parseTranscriptFile("a.md", "- 파일: a.m4a\n\n## 전사문\n\n본문").duration, null);
});

test("빈 본문은 빈 문자열(앱이 건너뜀)", () => {
  assert.equal(parseTranscriptFile("a.md", "- 파일: a.m4a\n\n## 전사문\n\n   \n").text, "");
  assert.equal(parseTranscriptFile("a.txt", "").text, "");
});

test("대장 이름 맞추기: 정확히 같음 > 확장자만 다름 > 없음", () => {
  const keys = ["통화 홍길동_261203_121830.m4a", "Voice 261205_090000.mp3"];
  assert.equal(findLedgerKey("통화 홍길동_261203_121830.m4a", keys), keys[0]);
  assert.equal(findLedgerKey("통화 홍길동_261203_121830", keys), keys[0]);
  assert.equal(findLedgerKey("Voice 261205_090000.m4a", keys), keys[1]);
  assert.equal(findLedgerKey("없는통화_261203_121830", keys), null);
});

test("키 결정: 머리말 있으면 그대로, 없으면 대장에서 찾고 못 찾으면 .m4a로 추정", () => {
  const keys = ["통화 홍길동_261203_121830.m4a"];
  assert.deepEqual(resolveKey({ key: "통화 홍길동_261203_121830", hasHeader: false }, keys), { key: keys[0], guessed: false });
  assert.deepEqual(resolveKey({ key: "통화 가나다_261203_130000", hasHeader: false }, keys), { key: "통화 가나다_261203_130000.m4a", guessed: true });
  assert.deepEqual(resolveKey({ key: "통화 가나다_261203_130000.m4a", hasHeader: true }, keys), { key: "통화 가나다_261203_130000.m4a", guessed: false });
});
