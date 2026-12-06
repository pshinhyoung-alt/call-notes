// PC 변환 도구(tools/pc_transcribe.py)나 앱의 "파일로 저장(.md)"이 만든 전사문 파일을 읽는다. 일반 .txt(글만 있는 파일)도 읽는다.
//
// .md 형식:
//   # 통화 녹음 - 홍길동
//
//   - 파일: 통화 홍길동_261203_121830.m4a      ← 대장에서 같은 통화를 찾는 이름
//   - 기준 일시: 2026-12-03 12:18
//   - 길이: 4분 31초
//
//   ## 전사문
//
//   (본문)
import { parseRecordingFilename, partsFromTimestamp, toInputValue } from "./filename.js";

const pad = (n) => String(n).padStart(2, "0");

// 반환: { key, hasHeader, text, duration(초|null), base("YYYY-MM-DDTHH:mm"), baseFrom, kind, who }
export function parseTranscriptFile(fileName, rawText, lastModified = Date.now()) {
  const text = String(rawText || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const field = (label) => {
    const m = new RegExp(`^- ${label}:[ \\t]*(.+?)[ \\t]*$`, "m").exec(text);
    return m ? m[1] : "";
  };

  const headerKey = field("파일");
  const hasHeader = Boolean(headerKey);
  const key = headerKey || fileName.replace(/\.[^.]+$/, "");

  // 본문: '## 전사문' 제목 뒤. 제목이 없으면 머리말 줄을 뺀 나머지(머리말도 없으면 파일 전체).
  const h = /^## 전사문[ \t]*$/m.exec(text);
  let body;
  if (h) body = text.slice(h.index + h[0].length);
  else if (hasHeader) body = text.replace(/^(?:# .*|- (?:파일|기준 일시|길이):.*)$/gm, "");
  else body = text;
  body = body.trim();

  // 길이: "1시간 2분 3초", "4분 31초", "45초"
  let duration = null;
  const d = /^(?:(\d+)\s*시간\s*)?(?:(\d+)\s*분\s*)?(\d+)\s*초$/.exec(field("길이"));
  if (d) duration = (Number(d[1] || 0) * 3600) + (Number(d[2] || 0) * 60) + Number(d[3]);

  // 기준 일시: 머리말 → 파일 이름 → 파일 수정 시각(한국 시간) 순서
  const parsed = parseRecordingFilename(key);
  let base, baseFrom;
  const b = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(field("기준 일시"));
  if (b) { base = `${b[1]}-${b[2]}-${b[3]}T${b[4]}:${b[5]}`; baseFrom = "파일 안의 기준 일시"; }
  else if (parsed.dt) { base = toInputValue(parsed.dt); baseFrom = "파일 이름"; }
  else { base = toInputValue(partsFromTimestamp(lastModified)); baseFrom = "파일 수정일(확인 필요)"; }

  return { key, hasHeader, text: body, duration, base, baseFrom, kind: parsed.kind, who: parsed.who };
}

// 대장에 이미 있는 통화와 같은 통화인지 이름(확장자 제외)으로 찾는다. 못 찾으면 null.
export function findLedgerKey(parsedKey, ledgerKeys) {
  const stem = (k) => k.replace(/\.[^.]+$/, "");
  const hit = ledgerKeys.find((k) => k === parsedKey) || ledgerKeys.find((k) => stem(k) === stem(parsedKey));
  return hit || null;
}

// .txt처럼 머리말이 없는 파일은 원래 녹음 파일 이름(확장자)을 알 수 없다. 대장에 같은 이름이 있으면 그것을 쓰고,
// 없으면 삼성 통화 녹음의 확장자인 .m4a 로 가정한다.
export function resolveKey(parsed, ledgerKeys) {
  const hit = findLedgerKey(parsed.key, ledgerKeys);
  if (hit) return { key: hit, guessed: false };
  if (parsed.hasHeader) return { key: parsed.key, guessed: false };
  return { key: `${parsed.key}.m4a`, guessed: true };
}
