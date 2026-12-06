// 통화 대장: 기록 모델, 파일에서 자동으로 얻는 항목, 저장소(IndexedDB, 실패 시 메모리).
// 날짜·요일·시각·길이·이름·번호는 변환(Whisper)이나 AI 없이 파일 자체에서 얻는다.

import { parseRecordingFilename, partsFromTimestamp } from "./filename.js";
import { weekday } from "./datecalc.js";

const WEEKDAYS = "일월화수목금토";
const pad = (n) => String(n).padStart(2, "0");
const PHONE_IN_TEXT = /(?<!\d)0\d{1,2}-?\d{3,4}-?\d{4}(?!\d)/;

export const weekdayLabel = (dateStr) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || "");
  return m ? WEEKDAYS[weekday({ y: +m[1], mo: +m[2], d: +m[3] })] : "";
};

export function formatPhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (/^\+?\s*82/.test(String(raw || "").trim())) { // 국제번호(+82 10-1234-5678)는 국내 형식으로
    const rest = d.slice(2);
    d = rest.startsWith("0") ? rest : "0" + rest;
  }
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return d.startsWith("02") ? `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 9 && d.startsWith("02")) return `${d.slice(0, 2)}-${d.slice(2, 5)}-${d.slice(5)}`;
  return String(raw || "").trim();
}

export function fmtDuration(sec) {
  if (sec == null || !isFinite(sec)) return "";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}시간 ${m}분 ${r}초` : m ? `${m}분 ${r}초` : `${r}초`;
}

export const emptyFields = () => ({ headline: "", summary: "", todo: "", schedule: "", category: "", memo: "" });

// 파일 정보 → 대장 기록(자동 항목만). 순수 함수라 테스트할 수 있다.
export function buildRecord({ name, size = 0, lastModified = Date.now(), durationSec = null }) {
  const p = parseRecordingFilename(name);
  const parts = p.dt || partsFromTimestamp(lastModified);
  let personName = "";
  let phone = "";
  if (p.who) {
    if (PHONE_IN_TEXT.test(p.who) && p.who.replace(/\D/g, "").length >= 9) phone = formatPhone(p.who);
    else personName = p.who;
  }
  const date = `${parts.y}-${pad(parts.mo)}-${pad(parts.d)}`;
  return {
    key: name,
    kind: p.kind,
    date,
    time: `${pad(parts.hh)}:${pad(parts.mi)}`,
    dateFrom: p.dt ? "filename" : "modified",
    durationSec: durationSec == null ? null : Math.round(durationSec),
    name: personName,
    phone,
    size,
    ...emptyFields(),
    createdAt: Date.now(),
  };
}

// 녹음 파일 없이 직접 입력한 통화 기록. 파일명이 없으므로 날짜·시각·무작위 값으로 고유한 key를 만든다.
export function buildManualRecord({ date, time, minutes = "", name = "", phone = "", ...fields }, now = Date.now(), rand = Math.random) {
  const suffix = Math.floor(rand() * 36 ** 4).toString(36).padStart(4, "0");
  const min = minutes === "" || minutes == null ? NaN : Number(minutes);
  const keep = Object.fromEntries(Object.keys(emptyFields()).map((k) => [k, String(fields[k] ?? "").trim()]));
  return {
    key: `수동입력_${String(date).replace(/-/g, "")}_${String(time).replace(":", "")}_${suffix}`,
    kind: "call",
    date,
    time,
    dateFrom: "edited",
    durationSec: isFinite(min) && min >= 0 ? Math.round(min * 60) : null,
    name: String(name).trim(),
    phone: formatPhone(phone),
    size: 0,
    ...keep,
    createdAt: now,
  };
}

// 브라우저 전용: <audio> 메타데이터로 길이만 읽는다(전체 디코딩보다 훨씬 가볍다).
export function getAudioDuration(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    const timer = setTimeout(() => done(null), 8000);
    a.preload = "metadata";
    a.onloadedmetadata = () => { clearTimeout(timer); done(isFinite(a.duration) ? a.duration : null); };
    a.onerror = () => { clearTimeout(timer); done(null); };
    a.src = url;
  });
}

// ---- 저장소 ----
const DB_NAME = "call-notes";
const STORE = "calls";

const CONTACTS = "contacts";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(CONTACTS)) db.createObjectStore(CONTACTS, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const tx = (db, mode, fn, store = STORE) =>
  new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });

// 저장소를 못 쓰면(시크릿 창 등) 이번 세션 동안만 메모리에 둔다. persistent=false면 화면에서 경고한다.
export async function openStore() {
  try {
    const db = await openDb();
    return {
      persistent: true,
      getAll: () => tx(db, "readonly", (s) => s.getAll()),
      put: (rec) => tx(db, "readwrite", (s) => s.put(rec)),
      remove: (key) => tx(db, "readwrite", (s) => s.delete(key)),
      contactsAll: () => tx(db, "readonly", (s) => s.getAll(), CONTACTS),
      contactsReplace: (list) => tx(db, "readwrite", (s) => { s.clear(); list.forEach((c) => s.put(c)); }, CONTACTS),
      contactsClear: () => tx(db, "readwrite", (s) => s.clear(), CONTACTS),
    };
  } catch {
    const mem = new Map();
    let contacts = [];
    return {
      persistent: false,
      getAll: async () => [...mem.values()],
      put: async (rec) => { mem.set(rec.key, rec); },
      remove: async (key) => { mem.delete(key); },
      contactsAll: async () => contacts,
      contactsReplace: async (list) => { contacts = [...list]; },
      contactsClear: async () => { contacts = []; },
    };
  }
}

export const sortRecords = (list) =>
  [...list].sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));

// ---- 백업 ----
export function toBackup(records) {
  return JSON.stringify({ app: "call-notes", version: 1, exportedAt: new Date().toISOString(), records }, null, 2);
}

export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("백업 파일을 읽을 수 없습니다(JSON 형식이 아님)."); }
  if (data?.app !== "call-notes" || !Array.isArray(data.records)) throw new Error("call-notes 백업 파일이 아닙니다.");
  const ok = data.records.filter((r) => r && typeof r.key === "string" && typeof r.date === "string");
  return { records: ok, skipped: data.records.length - ok.length };
}
