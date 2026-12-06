// 통화 대장 화면: 파일 선택 → 미리보기(수정 가능) → 대장 추가 → 목록·검색·수정·삭제 → 내보내기·백업.
import {
  buildManualRecord, buildRecord, emptyFields, fmtDuration, formatPhone, getAudioDuration, parseBackup,
  sortRecords, toBackup, weekdayLabel,
} from "./ledger.js";
import { downloadBlob, toCsv, toXlsx, XLSX_MIME } from "./export.js";
import { partsFromTimestamp } from "./filename.js";
import { matchContact, parseContactsFile } from "./contacts.js";
import { buildReportHtml } from "./report.js";
import { appsScriptCode, clearSheetSettings, isValidSheetUrl, loadSheetSettings, makeToken, saveSheetSettings, sendToSheet } from "./sheets.js";
import { getStore } from "./ledger-apply.js"; // 변환 탭과 같은 저장소 연결을 공유한다(저장소를 못 쓰는 환경에서도 같은 메모리를 보게 함)

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");

const stamp = () => {
  const p = partsFromTimestamp(Date.now());
  return `${p.y}${pad(p.mo)}${pad(p.d)}`;
};

// ---- 탭 ----
function showTab(name) {
  $("tab-ledger").hidden = name !== "ledger";
  $("tab-convert").hidden = name !== "convert";
  $("tabLedgerBtn").setAttribute("aria-selected", String(name === "ledger"));
  $("tabConvertBtn").setAttribute("aria-selected", String(name === "convert"));
  if (name === "ledger" && store) reload(); // 변환 탭에서 반영한 내용을 보여준다
}
$("tabLedgerBtn").addEventListener("click", () => showTab("ledger"));
$("tabConvertBtn").addEventListener("click", () => showTab("convert"));

// ---- 상태 ----
let store;
let records = [];
let pending = [];
let contacts = [];

async function reload() {
  records = sortRecords(await store.getAll());
  contacts = await store.contactsAll();
  renderList();
  renderContactsInfo();
}

// ---- 파일 선택 → 미리보기 ----
$("ledgerPick").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  $("pending").textContent = files.length ? "파일 정보를 읽는 중…" : "";
  const existing = new Set(records.map((r) => r.key));
  pending = [];
  for (const f of files) {
    const durationSec = await getAudioDuration(f);
    const rec = buildRecord({ name: f.name, size: f.size, lastModified: f.lastModified, durationSec });
    let fromContacts = false;
    if (!rec.phone && rec.name) {
      const m = matchContact(rec.name, contacts);
      if (m) { rec.phone = m.phone; fromContacts = true; }
    }
    pending.push({ rec, fromContacts, checked: !existing.has(rec.key), duplicate: existing.has(rec.key) });
  }
  renderPending();
});

function renderPending() {
  const box = $("pending");
  box.replaceChildren(...pending.map((p) => {
    const r = p.rec;
    const el = document.createElement("div");
    el.className = "card";
    el.innerHTML = `
      <label><input type="checkbox" class="chk" /> <strong class="fname"></strong></label>
      <div class="muted info"></div>
      <div class="grid2">
        <div><label>날짜</label><input type="date" class="d" /></div>
        <div><label>시작시각</label><input type="time" class="t" /></div>
        <div><label>상대방 이름</label><input type="text" class="n" /></div>
        <div><label>전화번호</label><input type="text" class="p" inputmode="tel" /></div>
      </div>
      <label>구분</label>
      <select class="k"><option value="call">통화</option><option value="memo">일반 녹음</option></select>`;
    el.querySelector(".chk").checked = p.checked;
    el.querySelector(".fname").textContent = r.key;
    const warn = [];
    if (p.duplicate) warn.push('<span class="chip warn">이미 대장에 있음</span>');
    if (p.fromContacts) warn.push('<span class="chip">번호: 연락처에서 채움 · 확인</span>');
    if (r.dateFrom === "modified") warn.push('<span class="chip warn">날짜를 파일명에서 못 읽어 수정일 사용 · 확인</span>');
    el.querySelector(".info").innerHTML = `길이 ${fmtDuration(r.durationSec) || "알 수 없음"} ${warn.join("")}`;
    el.querySelector(".d").value = r.date;
    el.querySelector(".t").value = r.time;
    el.querySelector(".n").value = r.name;
    el.querySelector(".p").value = r.phone;
    el.querySelector(".k").value = r.kind;
    el.querySelector(".chk").addEventListener("change", (ev) => { p.checked = ev.target.checked; updateAddBtn(); });
    el.querySelector(".d").addEventListener("input", (ev) => { r.date = ev.target.value; });
    el.querySelector(".t").addEventListener("input", (ev) => { r.time = ev.target.value; });
    el.querySelector(".n").addEventListener("input", (ev) => { r.name = ev.target.value.trim(); });
    el.querySelector(".p").addEventListener("change", (ev) => { r.phone = formatPhone(ev.target.value); ev.target.value = r.phone; });
    el.querySelector(".k").addEventListener("change", (ev) => { r.kind = ev.target.value; });
    return el;
  }));
  updateAddBtn();
}

function updateAddBtn() {
  const n = pending.filter((p) => p.checked).length;
  $("addBtn").hidden = pending.length === 0;
  $("addBtn").disabled = n === 0;
  $("addBtn").textContent = `선택한 ${n}건을 대장에 추가`;
}

$("addBtn").addEventListener("click", async () => {
  const picked = pending.filter((p) => p.checked);
  const existing = new Map(records.map((r) => [r.key, r]));
  for (const p of picked) {
    // 같은 파일을 다시 추가하면 자동 항목만 새로 읽고, 이미 적어 둔 요약·메모는 보존한다.
    const old = existing.get(p.rec.key);
    const merged = old ? { ...p.rec, ...pickFields(old), createdAt: old.createdAt } : p.rec;
    await store.put(merged);
  }
  pending = [];
  $("pending").replaceChildren();
  $("ledgerPick").value = "";
  updateAddBtn();
  await reload();
});

const FIELD_KEYS = Object.keys(emptyFields());
const pickFields = (r) => Object.fromEntries(FIELD_KEYS.map((k) => [k, r[k] ?? ""]));

// ---- 목록 ----
const searchText = (r) =>
  [r.date, weekdayLabel(r.date), r.time, r.name, r.phone, r.headline, r.summary, r.todo, r.schedule, r.category, r.memo, r.key]
    .join(" ").toLowerCase();

const visible = () => {
  const q = $("q").value.trim().toLowerCase();
  return q ? records.filter((r) => searchText(r).includes(q)) : records;
};

$("q").addEventListener("input", renderList);

function renderList() {
  const list = visible();
  const aiTotal = records.reduce((n, r) => n + (r.ai?.usd || 0), 0); // 이 앱이 AI에 쓴 대략의 비용 합계(화면 표시용 추정치)
  $("countLabel").textContent = (list.length === records.length ? `${records.length}건` : `${list.length} / ${records.length}건`) +
    (aiTotal > 0 ? ` · AI 비용 합계 약 $${aiTotal.toFixed(3)}` : "");
  $("storeWarn").hidden = store.persistent;
  if (!list.length) {
    $("ledgerList").innerHTML = `<div class="muted" style="margin:8px 0">${records.length ? "검색 결과가 없습니다." : "아직 기록이 없습니다. 위에서 통화 파일을 골라 추가하세요."}</div>`;
    return;
  }
  $("ledgerList").replaceChildren(...list.map(recordCard));
}

function recordCard(r) {
  const el = document.createElement("div");
  el.className = "card";
  const who = [r.name, r.phone].filter(Boolean).join(" · ") || "(상대방 미입력)";
  el.innerHTML = `
    <div class="rec-head"></div>
    <div class="muted sub1"></div>
    <div class="headline"></div>
    <div class="muted aimeta"></div>
    <details>
      <summary>상세 보기 · 수정</summary>
      <div class="grid2">
        <div><label>날짜</label><input type="date" data-k="date" /></div>
        <div><label>시작시각</label><input type="time" data-k="time" /></div>
        <div><label>상대방 이름</label><input type="text" data-k="name" /></div>
        <div><label>전화번호</label><input type="text" data-k="phone" inputmode="tel" /></div>
      </div>
      <label>구분</label>
      <select data-k="kind"><option value="call">통화</option><option value="memo">일반 녹음</option></select>
      <label>한 줄 요약</label><input type="text" data-k="headline" />
      <label>핵심 내용</label><textarea data-k="summary" style="min-height:100px"></textarea>
      <label>할 일</label><textarea data-k="todo" style="min-height:70px"></textarea>
      <label>일정</label><textarea data-k="schedule" style="min-height:60px"></textarea>
      <label>분류</label><input type="text" data-k="category" placeholder="예: 업무, 병원, 계약" />
      <label>메모</label><textarea data-k="memo" style="min-height:60px"></textarea>
      <div class="row">
        <button type="button" class="save">저장</button>
        <button type="button" class="sub pdf">이 통화 PDF</button>
        <button type="button" class="sub del">삭제</button>
      </div>
    </details>`;
  el.querySelector(".rec-head").textContent = `${r.date}(${weekdayLabel(r.date)}) ${r.time} · ${fmtDuration(r.durationSec) || "길이 미상"}`;
  el.querySelector(".sub1").textContent = `${r.kind === "call" ? "통화" : "일반 녹음"} · ${who}${r.category ? " · " + r.category : ""}`;
  el.querySelector(".headline").textContent = r.headline || "";
  if (r.ai) el.querySelector(".aimeta").textContent = `AI 정리 ${r.ai.runs}회 · ${r.ai.model} · 입력 ${r.ai.inTok.toLocaleString()}·출력 ${r.ai.outTok.toLocaleString()}토큰 · 약 $${r.ai.usd.toFixed(3)}`;
  el.querySelectorAll("[data-k]").forEach((i) => { i.value = r[i.dataset.k] ?? ""; });
  el.querySelector(".save").addEventListener("click", async () => {
    const next = { ...r };
    el.querySelectorAll("[data-k]").forEach((i) => { next[i.dataset.k] = i.value; });
    next.phone = formatPhone(next.phone);
    next.name = next.name.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next.date)) { alert("날짜를 입력하세요."); return; }
    next.dateFrom = r.date === next.date && r.time === next.time ? r.dateFrom : "edited";
    await store.put(next);
    await reload();
  });
  el.querySelector(".pdf").addEventListener("click", () => printRecords([r]));
  el.querySelector(".del").addEventListener("click", async () => {
    if (!confirm(`${r.date} ${r.time} 기록을 삭제할까요? 되돌릴 수 없습니다.`)) return;
    await store.remove(r.key);
    await reload();
  });
  return el;
}

// ---- 내보내기 · 백업 ----
const exportList = () => {
  const list = visible();
  if (!list.length) { alert("내보낼 기록이 없습니다."); return null; }
  return list;
};
$("xlsxBtn").addEventListener("click", () => {
  const l = exportList();
  if (l) downloadBlob(toXlsx(l), `통화대장_${stamp()}.xlsx`, XLSX_MIME);
});
$("csvBtn").addEventListener("click", () => {
  const l = exportList();
  if (l) downloadBlob(toCsv(l), `통화대장_${stamp()}.csv`, "text/csv;charset=utf-8");
});
// 인쇄 화면(→ PDF로 저장). 보고서 영역만 인쇄되도록 index.html의 인쇄용 CSS가 나머지를 숨긴다.
function printRecords(list) {
  const area = $("print-area");
  const p = partsFromTimestamp(Date.now());
  area.innerHTML = buildReportHtml(list, { generatedAt: `${p.y}-${pad(p.mo)}-${pad(p.d)} 작성` });
  const clear = () => { area.replaceChildren(); window.removeEventListener("afterprint", clear); };
  window.addEventListener("afterprint", clear);
  window.print();
}
$("pdfBtn").addEventListener("click", () => {
  const l = exportList();
  if (l) printRecords(l);
});

$("backupBtn").addEventListener("click", () => {
  if (!records.length) { alert("백업할 기록이 없습니다."); return; }
  downloadBlob(toBackup(records), `call-notes-백업_${stamp()}.json`, "application/json");
  $("backupMsg").textContent = `${records.length}건을 백업 파일로 저장했습니다.`;
});
$("restoreBtn").addEventListener("click", () => $("restorePick").click());
$("restorePick").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const { records: incoming, skipped } = parseBackup(await f.text());
    const existing = new Set(records.map((r) => r.key));
    const overwritten = incoming.filter((r) => existing.has(r.key)).length;
    if (overwritten && !confirm(`백업에 있는 ${overwritten}건은 이미 대장에 있어 백업 내용으로 덮어씁니다. 계속할까요?`)) return;
    for (const r of incoming) await store.put({ ...emptyFields(), ...r });
    await reload();
    $("backupMsg").textContent = `${incoming.length}건을 복원했습니다${skipped ? ` (읽을 수 없는 ${skipped}건 제외)` : ""}.`;
  } catch (err) {
    $("backupMsg").textContent = err.message;
  } finally {
    e.target.value = "";
  }
});

// ---- 연락처 ----
function renderContactsInfo() {
  const n = contacts.length;
  $("contactsMsg").textContent = n ? `가져온 연락처 ${n}명이 이 폰에 저장되어 있습니다.` : "가져온 연락처가 없습니다.";
  $("fillBtn").disabled = n === 0;
  $("contactsClearBtn").disabled = n === 0;
}

$("contactsBtn").addEventListener("click", () => $("contactsPick").click());
$("contactsPick").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const list = parseContactsFile(await f.text());
    if (!list.length) throw new Error("전화번호가 있는 연락처를 찾지 못했습니다. 연락처 앱에서 내보낸 .vcf 파일이나 구글 연락처 CSV인지 확인하세요.");
    await store.contactsReplace(list);
    contacts = list;
    renderContactsInfo();
    $("contactsMsg").textContent = `연락처 ${list.length}명을 가져왔습니다(전화번호가 있는 연락처만). "번호 비어 있는 기록에 채우기"를 눌러 보세요.`;
  } catch (err) {
    $("contactsMsg").textContent = err.message;
  } finally {
    e.target.value = "";
  }
});

$("fillBtn").addEventListener("click", async () => {
  const todo = [];
  for (const r of records) {
    if (r.phone || !r.name) continue;
    const m = matchContact(r.name, contacts);
    if (m) todo.push({ r, m });
  }
  if (!todo.length) { $("contactsMsg").textContent = "채울 수 있는 기록이 없습니다(번호가 이미 있거나, 이름이 연락처와 맞지 않거나, 동명이인이 있습니다)."; return; }
  const sample = todo.slice(0, 8).map(({ r, m }) => `${r.name} → ${m.phone}${m.exact ? "" : " (비슷한 이름)"}`).join("\n");
  if (!confirm(`${todo.length}건의 전화번호를 채웁니다.\n\n${sample}${todo.length > 8 ? "\n…" : ""}\n\n계속할까요?`)) return;
  for (const { r, m } of todo) await store.put({ ...r, phone: m.phone });
  await reload();
  $("contactsMsg").textContent = `${todo.length}건의 전화번호를 채웠습니다.`;
});

$("contactsClearBtn").addEventListener("click", async () => {
  if (!confirm("가져온 연락처를 모두 지울까요? 이미 채워진 전화번호는 그대로 남습니다.")) return;
  await store.contactsClear();
  contacts = [];
  renderContactsInfo();
});

// ---- 녹음 없이 직접 추가 ----
{
  const nowFill = () => { // 열 때마다 비어 있는 날짜·시각을 '지금(한국 시간)'으로 채운다
    const p = partsFromTimestamp(Date.now());
    if (!$("mDate").value) $("mDate").value = `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
    if (!$("mTime").value) $("mTime").value = `${pad(p.hh)}:${pad(p.mi)}`;
  };
  $("manualCard").addEventListener("toggle", () => { if ($("manualCard").open) nowFill(); });
  $("mAdd").addEventListener("click", async () => {
    const msg = (t) => { $("mMsg").textContent = t; };
    if (!/^\d{4}-\d{2}-\d{2}$/.test($("mDate").value) || !/^\d{2}:\d{2}$/.test($("mTime").value)) { msg("날짜와 시작시각을 입력하세요."); return; }
    if (!$("mName").value.trim() && !$("mPhone").value.trim() && !$("mHead").value.trim() && !$("mSum").value.trim()) { msg("상대방이나 전화번호, 요약 중 하나는 입력하세요."); return; }
    const rec = buildManualRecord({
      date: $("mDate").value, time: $("mTime").value, minutes: $("mMin").value, name: $("mName").value, phone: $("mPhone").value,
      headline: $("mHead").value, summary: $("mSum").value, todo: $("mTodo").value, schedule: $("mSch").value, category: $("mCat").value,
    });
    let note = "";
    if (!rec.phone && rec.name) {
      const m = matchContact(rec.name, contacts);
      if (m) { rec.phone = m.phone; note = " 전화번호는 연락처에서 채웠습니다."; }
    }
    await store.put(rec);
    for (const id of ["mName", "mPhone", "mMin", "mCat", "mHead", "mSum", "mTodo", "mSch"]) $(id).value = "";
    $("mDate").value = ""; $("mTime").value = ""; nowFill();
    await reload();
    msg(`대장에 추가했습니다.${note}`);
  });
}

// ---- 구글 시트로 보내기(선택) ----
{
  const s0 = loadSheetSettings();
  $("sheetUrl").value = s0.url || "";
  $("sheetToken").value = s0.token || "";
  const msg = (t) => { $("sheetMsg").textContent = t; };
  const current = () => ({ url: $("sheetUrl").value.trim(), token: $("sheetToken").value.trim() });

  $("tokenBtn").addEventListener("click", () => { $("sheetToken").value = makeToken(); msg("토큰을 만들었습니다. 이어서 '스크립트 코드 복사'를 누르세요(코드에 이 토큰이 들어갑니다)."); });
  $("scriptBtn").addEventListener("click", async () => {
    const { token } = current();
    if (!token) { msg("먼저 '토큰 만들기'를 누르세요."); return; }
    try { await navigator.clipboard.writeText(appsScriptCode(token)); msg("스크립트 코드를 복사했습니다. 시트의 Apps Script에 붙여 넣으세요."); }
    catch { msg("복사하지 못했습니다. 브라우저의 클립보드 권한을 확인하세요."); }
  });
  $("sheetSave").addEventListener("click", () => {
    const c = current();
    if (c.url && !isValidSheetUrl(c.url)) { msg("주소가 올바르지 않습니다. https://script.google.com/macros/s/…/exec 형식이어야 합니다."); return; }
    msg(saveSheetSettings(c) ? "설정을 이 폰에 저장했습니다." : "저장소를 쓸 수 없어 이번 접속 동안만 유지됩니다.");
  });
  $("sheetForget").addEventListener("click", () => {
    if (!confirm("저장된 시트 주소와 토큰을 지울까요? (이미 시트에 보낸 내용은 그대로 남습니다.)")) return;
    clearSheetSettings();
    $("sheetUrl").value = ""; $("sheetToken").value = "";
    msg("설정을 지웠습니다.");
  });
  $("sheetSend").addEventListener("click", async () => {
    const c = current();
    if (!isValidSheetUrl(c.url) || !c.token) { msg("웹 앱 주소와 토큰을 먼저 입력하고 '설정 저장'을 누르세요."); return; }
    const list = visible();
    if (!list.length) { msg("보낼 기록이 없습니다."); return; }
    if (!confirm(`${list.length}건의 이름·전화번호·요약을 내 구글 시트로 전송합니다.\n구글 서버로 나가는 것이 맞나요?`)) return;
    $("sheetSend").disabled = true;
    msg("보내는 중…");
    try {
      const r = await sendToSheet({ ...c, records: list });
      msg(r.unconfirmed
        ? `전송했지만 구글의 응답을 확인하지 못한 항목이 ${r.unconfirmed}건 있습니다. 시트를 열어 확인하세요.${r.added + r.updated ? ` (확인된 것: 추가 ${r.added}, 갱신 ${r.updated})` : ""}`
        : `시트에 반영했습니다: 새로 추가 ${r.added}건, 기존 줄 갱신 ${r.updated}건.`);
    } catch (err) { msg("보내지 못했습니다: " + err.message); }
    finally { $("sheetSend").disabled = false; }
  });
}

// ---- 시작 ----
store = await getStore();
await reload();
