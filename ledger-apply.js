// 변환 탭의 결과(AI 답변)를 통화 대장에 반영한다. 같은 파일(파일명)이 이미 있으면 사용자가 적은 내용을 지키며 합친다.
import { buildRecord, openStore } from "./ledger.js";
import { matchContact } from "./contacts.js";

let storeP;
export const getStore = () => (storeP ??= openStore());

const AI_FIELDS = ["headline", "summary", "todo", "schedule", "category"];

// file: {name,size,lastModified}, base: "YYYY-MM-DDTHH:mm"(화면에서 확인·수정한 기준 일시), ai: parseAiResult 결과
export async function saveToLedger({ file, kind, base, duration, ai }) {
  const store = await getStore();
  const old = (await store.getAll()).find((r) => r.key === file.name);
  const rec = buildRecord({ name: file.name, size: file.size, lastModified: file.lastModified, durationSec: duration });
  const [date, time] = base.split("T");
  if (date) rec.date = date;
  if (time) rec.time = time;
  rec.kind = kind;
  if (old) {
    for (const k of ["name", "phone", "memo", ...AI_FIELDS]) rec[k] = old[k] || rec[k] || "";
    rec.createdAt = old.createdAt;
    // 대장에서 날짜·시각을 직접 고친 기록은 그 값을 지킨다
    if (old.dateFrom === "edited") Object.assign(rec, { date: old.date, time: old.time, dateFrom: "edited" });
  }
  for (const k of AI_FIELDS) if (ai[k]) rec[k] = ai[k];
  if (!rec.name && ai.person) rec.name = ai.person;
  if (!rec.phone && ai.phone) rec.phone = ai.phone;
  if (ai.memo && !(rec.memo || "").includes(ai.memo)) rec.memo = [rec.memo, ai.memo].filter(Boolean).join("\n");
  if (!rec.phone && rec.name) {
    const m = matchContact(rec.name, await store.contactsAll());
    if (m) rec.phone = m.phone;
  }
  await store.put(rec);
  return { rec, created: !old };
}
