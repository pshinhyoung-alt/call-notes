// 연락처 CSV(구글 연락처 내보내기 등)를 읽어 이름으로 전화번호를 찾는다. 연락처는 이 기기 안에만 저장한다.
import { formatPhone } from "./ledger.js";

export function parseCsv(text) {
  const src = text.replace(/^﻿/, "");
  const rows = [];
  let row = [], cur = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

export const normName = (s) => String(s || "").toLowerCase().replace(/[\s\-_.()·,]/g, "");

const findCols = (header, re) => header.map((h, i) => (re.test(h.trim()) ? i : -1)).filter((i) => i >= 0);

// 구글 연락처 CSV("First Name","Last Name","Organization Name","Phone 1 - Value" …)와 이름/전화 열이 있는 일반 CSV를 읽는다.
export function buildContacts(rows) {
  if (rows.length < 2) return [];
  const header = rows[0];
  const nameCol = findCols(header, /^(name|display name|이름|성명)$/i);
  const first = findCols(header, /^(first name|given name|이름\(名\))$/i);
  const last = findCols(header, /^(last name|family name|성)$/i);
  const org = findCols(header, /^(organization.*name|organization 1 - name|company|회사)$/i);
  const phoneCols = findCols(header, /(phone.*value|^phone$|^mobile|전화|휴대)/i);
  const out = [];
  for (const r of rows.slice(1)) {
    const g = (cols) => (cols.length ? (r[cols[0]] || "").trim() : "");
    const phones = phoneCols.flatMap((i) => String(r[i] || "").split(/\s*:::\s*/)); // 구글은 한 칸에 여러 번호를 ":::"로 잇는다
    const c = makeContact({ full: g(nameCol), first: g(first), last: g(last), org: g(org), phones });
    if (c) out.push(c);
  }
  return out;
}

// 이름 후보(표시 이름, 성+이름, 이름+성, +회사)와 번호 목록으로 연락처 하나를 만든다. 번호가 없으면 null.
function makeContact({ full = "", first = "", last = "", org = "", phones = [] }) {
  const ph = phones.map((p) => String(p).trim()).filter((p) => p.replace(/\D/g, "").length >= 8);
  if (!ph.length) return null;
  const cands = new Set([full, `${last}${first}`, `${first}${last}`, first && last ? "" : first || last].filter(Boolean));
  for (const base of [...cands]) if (org) { cands.add(base + org); cands.add(org + base); }
  if (!full && org) cands.add(org);
  const names = [...cands].map(normName).filter((n) => n.length >= 2);
  if (!names.length) return null;
  return { id: `${names[0]}|${ph[0]}`, display: full || `${last}${first}` || org, names, phones: ph };
}

// ---- vCard (.vcf): 폰 연락처 앱의 "내보내기" 결과. 3.0/2.1, 줄 접기, 삼성의 quoted-printable 한글을 처리한다. ----
function decodeQp(value, charset) {
  const bytes = [];
  for (let i = 0; i < value.length; i++) {
    const m = /^=([0-9A-Fa-f]{2})/.exec(value.slice(i, i + 3));
    if (m) { bytes.push(parseInt(m[1], 16)); i += 2; }
    else bytes.push(...new TextEncoder().encode(value[i]));
  }
  try { return new TextDecoder(/euc-?kr/i.test(charset) ? "euc-kr" : "utf-8").decode(Uint8Array.from(bytes)); }
  catch { return value; }
}

export function parseVcf(text) {
  // 1) 표준 줄 접기(공백·탭으로 시작하는 줄은 앞 줄에 이어 붙임)
  const raw = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  // 2) quoted-printable 소프트 줄바꿈(줄이 =로 끝나면 다음 줄을 이어 붙임). 사진 같은 base64 줄은 건드리지 않는다.
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    let line = raw[i];
    if (/QUOTED-PRINTABLE/i.test(line.split(":")[0])) while (line.endsWith("=") && i + 1 < raw.length) line = line.slice(0, -1) + raw[++i];
    lines.push(line);
  }
  const out = [];
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VCARD/i.test(line)) { cur = { full: "", first: "", last: "", org: "", phones: [] }; continue; }
    if (/^END:VCARD/i.test(line)) { const c = cur && makeContact(cur); if (c) out.push(c); cur = null; continue; }
    if (!cur) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const [nameRaw, ...params] = line.slice(0, idx).split(";");
    const prop = nameRaw.replace(/^.*\./, "").toUpperCase(); // item1.TEL 같은 그룹 접두어 제거
    let value = line.slice(idx + 1);
    if (params.some((p) => /ENCODING=QUOTED-PRINTABLE/i.test(p) || /^QUOTED-PRINTABLE$/i.test(p))) {
      value = decodeQp(value, params.find((p) => /CHARSET=/i.test(p)) || "");
    }
    value = value.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1");
    if (prop === "FN") cur.full = value.trim();
    else if (prop === "N") { const p = value.split(";"); cur.last = (p[0] || "").trim(); cur.first = (p[1] || "").trim(); }
    else if (prop === "ORG") cur.org = value.split(";")[0].trim();
    else if (prop === "TEL") cur.phones.push(value.replace(/^tel:/i, ""));
  }
  return out;
}

// CSV 또는 vCard 파일 내용을 보고 알맞게 읽는다.
export const parseContactsFile = (text) => (/BEGIN:VCARD/i.test(text) ? parseVcf(text) : buildContacts(parseCsv(text)));

const pickPhone = (phones) => formatPhone(phones.find((p) => /^\+?(82)?0?1[016-9]/.test(p.replace(/[\s-]/g, "")) ) || phones[0]);

// 같은 이름이 여러 명이면 모호하므로 번호를 채우지 않는다. 포함 관계 일치는 이름이 3자 이상이고 유일할 때만 쓴다.
export function matchContact(name, contacts) {
  const n = normName(name);
  if (n.length < 2) return null;
  const exact = contacts.filter((c) => c.names.includes(n));
  if (exact.length === 1) return { phone: pickPhone(exact[0].phones), exact: true, display: exact[0].display };
  if (exact.length > 1) return null;
  const loose = contacts.filter((c) => c.names.some((cn) => cn.length >= 3 && (n.includes(cn) || (n.length >= 3 && cn.includes(n)))));
  if (loose.length === 1) return { phone: pickPhone(loose[0].phones), exact: false, display: loose[0].display };
  return null;
}
