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
    const phones = phoneCols
      .flatMap((i) => String(r[i] || "").split(/\s*:::\s*/)) // 구글은 한 칸에 여러 번호를 ":::"로 잇는다
      .map((p) => p.trim())
      .filter((p) => p.replace(/\D/g, "").length >= 8);
    if (!phones.length) continue;
    const full = g(nameCol);
    const f = g(first), l = g(last), o = g(org);
    const cands = new Set([full, `${l}${f}`, `${f}${l}`, f && l ? "" : f || l].filter(Boolean));
    for (const base of [...cands]) if (o) { cands.add(base + o); cands.add(o + base); }
    const names = [...cands].map(normName).filter((n) => n.length >= 2);
    if (!names.length) continue;
    out.push({ id: `${names[0]}|${phones[0]}`, display: full || `${l}${f}` || o, names, phones });
  }
  return out;
}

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
