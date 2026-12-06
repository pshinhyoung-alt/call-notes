import { decodeTo16kMono } from "./audio.js";
import { parseRecordingFilename, toInputValue, partsFromTimestamp } from "./filename.js";
import { buildPrompt } from "./prompt.js";
import { parseSchedules } from "./parse-schedule.js";
import { buildGcalUrl } from "./gcal.js";
import { maskSensitive } from "./mask.js";
import { fmtDateTime, fmtDate, parseInputValue } from "./datecalc.js";
import { buildStructuredPrompt, parseAiResult, aiEventToCandidate } from "./ai-result.js";
import { getStore, saveToLedger } from "./ledger-apply.js";
import { loadAiSettings, monthSpendUsd } from "./ai-config.js";
import { parseTranscriptFile, resolveKey } from "./transcript-import.js";
import { buildIcs } from "./ics.js";
import { downloadBlob } from "./export.js";

const $ = (id) => document.getElementById(id);
const LONG_FILE_S = 20 * 60;

// items: { id, file, who, base, status: wait|run|done|fail, error, result }
let items = [];
let worker = null;
let running = false;

const fmtDur = (s) => `${Math.floor(s / 60)}분 ${Math.round(s % 60)}초`;

function newWorker() {
  if (worker) worker.terminate();
  worker = new Worker("./worker.js", { type: "module" });
}

// PC에서 변환한 전사문(.md/.txt)을 불러와 변환 없이 바로 AI 정리·대장 저장·일정 등록 카드를 만든다.
$("importPick").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  const msg = $("importMsg");
  if (!files.length) return;
  msg.textContent = "읽는 중…";
  const notes = [];
  let n = 0;
  try {
    const keys = (await (await getStore()).getAll()).map((r) => r.key);
    for (const f of files) {
      const p = parseTranscriptFile(f.name, await f.text(), f.lastModified);
      if (!p.text) { notes.push(`${f.name}: 전사문이 비어 있어 건너뜀`); continue; }
      const { key, guessed } = resolveKey(p, keys);
      if (guessed) notes.push(`${f.name}: 머리말이 없어 원래 녹음 이름을 "${key}"로 추정했습니다(대장에 같은 통화가 없었음)`);
      addResult({
        kind: p.kind, who: p.who, base: p.base,
        file: { name: key, size: 0, lastModified: f.lastModified },
        result: { text: p.text, duration: p.duration || 0, device: "pc", source: "PC에서 변환한 전사문", loadMs: 0, transcribeMs: 0, gpuNote: "" },
      });
      if (p.baseFrom.includes("확인 필요")) notes.push(`${key}: 기준 일시를 파일 수정일로 두었습니다. 카드에서 확인하세요`);
      n++;
    }
  } catch (err) {
    notes.push("읽지 못했습니다: " + err.message);
  }
  msg.textContent = `${n}건을 불러왔습니다. 아래 "결과"에서 이어서 정리하세요.` + (notes.length ? " " + notes.join(" / ") : "");
  e.target.value = "";
});

$("files").addEventListener("change", (e) => {
  items = [...e.target.files].map((file, i) => {
    const parsed = parseRecordingFilename(file.name);
    const parts = parsed.dt || partsFromTimestamp(file.lastModified);
    return {
      id: i,
      file,
      kind: parsed.kind,
      who: parsed.who,
      base: toInputValue(parts),
      baseFrom: parsed.dt ? "파일명" : "수정일(확인 필요)",
      status: "wait",
    };
  });
  renderList();
});

function renderList() {
  const el = $("list");
  if (!items.length) { el.textContent = "선택된 파일이 없습니다."; $("run").disabled = true; $("retry").disabled = true; return; }
  el.replaceChildren(...items.map((it) => {
    const d = document.createElement("div");
    d.className = "card";
    const stText = { wait: "대기", run: "처리 중", done: "완료", fail: "실패" }[it.status];
    const stCls = it.status === "done" ? "st-done" : it.status === "fail" ? "st-fail" : "";
    d.innerHTML = `
      <div><strong></strong> <span class="${stCls}">${stText}</span></div>
      <div class="muted fsize"></div>
      <label>종류</label>
      <select class="kind">
        <option value="call"${it.kind === "call" ? " selected" : ""}>통화 녹음</option>
        <option value="memo"${it.kind === "memo" ? " selected" : ""}>일반 녹음 (회의·강의·메모 등)</option>
      </select>
      <label>기준 일시 (${it.baseFrom})</label>
      <input type="datetime-local" class="base" value="${it.base}" />
      ${it.error ? `<div class="st-fail err"></div>` : ""}`;
    d.querySelector("strong").textContent = it.file.name;
    d.querySelector(".fsize").textContent = `${(it.file.size / 1024 / 1024).toFixed(1)} MB`;
    if (it.error) d.querySelector(".err").textContent = it.error;
    d.querySelector(".base").addEventListener("change", (ev) => { it.base = ev.target.value; it.baseFrom = "직접 입력"; });
    d.querySelector(".kind").addEventListener("change", (ev) => { it.kind = ev.target.value; });
    return d;
  }));
  $("run").disabled = running || !items.some((i) => i.status === "wait");
  $("retry").disabled = running || !items.some((i) => i.status === "fail");
}

function setStatus(text, pct) {
  $("progressCard").hidden = false;
  $("status").textContent = text;
  if (pct != null) $("bar").value = pct;
}

function transcribeInWorker(payload, label) {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "download") setStatus(`${label} 모델 내려받는 중… ${Math.round(m.progress)}%`, m.progress);
      else if (m.type === "info") setStatus(m.message);
      else if (m.type === "stage" && m.stage === "loading") setStatus(`${label} 모델 준비 중…`, 0);
      else if (m.type === "stage" && m.stage === "transcribing") setStatus(`${label} 변환 중 (${m.device})`, 0);
      else if (m.type === "chunk") setStatus(`${label} 변환 중 ${m.done}/${m.total} 구간`, (m.done / m.total) * 100);
      else if (m.type === "done") resolve(m);
      else if (m.type === "error") reject(new Error(m.message));
    };
    worker.onerror = (e) => reject(new Error(e.message || "워커 오류"));
    worker.postMessage(payload, [payload.pcm.buffer]);
  });
}

async function processQueue(targetStatuses) {
  if (running) return;
  running = true;
  const todo = items.filter((i) => targetStatuses.includes(i.status));
  if (!worker) newWorker();
  for (const it of todo) {
    it.status = "run"; it.error = ""; renderList();
    const label = `[${it.file.name}]`;
    try {
      setStatus(`${label} 오디오 디코딩 중…`, 0);
      const { pcm, duration } = await decodeTo16kMono(it.file);
      if (duration > LONG_FILE_S) setStatus(`${label} ${fmtDur(duration)} 분량: 오래 걸리거나 메모리가 부족할 수 있습니다.`);
      const res = await transcribeInWorker(
        { model: $("model").value, wantGpu: $("gpu").checked, pcm, duration },
        label,
      );
      it.status = "done";
      it.result = { ...res, duration };
      addResult(it);
      if (duration > LONG_FILE_S) newWorker(); // 긴 파일 뒤에는 메모리를 비운다
    } catch (err) {
      it.status = "fail";
      it.error = String(err.message || err);
      newWorker(); // 실패 뒤에는 깨끗한 워커로
    }
    renderList();
  }
  running = false;
  setStatus("모두 처리했습니다.", 100);
  renderList();
}

$("run").addEventListener("click", () => processQueue(["wait"]));
$("retry").addEventListener("click", () => processQueue(["fail"]));

export function addResult(it) {
  const r = it.result;
  const card = document.createElement("div");
  card.className = "card";
  card.innerHTML = `
    <strong></strong>
    <div class="muted"></div>
    <label>전사 결과 (수정 가능)</label>
    <textarea></textarea>
    <label><input type="checkbox" class="mask" checked /> 복사할 때 전화번호·계좌번호 형식 가리기 (한글로 적힌 번호는 못 가립니다)</label>
    <div class="row">
      <button type="button" class="copyStructured">대장용 구조화 프롬프트 복사</button>
      <button type="button" class="copyPrompt sub"></button>
      <button type="button" class="copy sub">전사문만 복사</button>
      <button type="button" class="export sub">파일로 저장(.md)</button>
    </div>
    <h3 style="font-size:1rem;margin:16px 0 4px">대장에 정리하기</h3>
    <div class="row"><button type="button" class="runAi">AI로 자동 정리 (대장 저장까지)</button></div>
    <div class="muted">위쪽 'AI 자동 정리 설정'에서 API 키를 저장해 두면 한 번에 요약·할 일·일정이 대장에 들어갑니다. 전사문이 AI 서버로 전송됩니다.</div>
    <div class="muted" style="margin-top:10px"><b>또는 직접 AI 앱으로:</b> ① 위 "대장용 구조화 프롬프트 복사"(또는 아래 "AI 앱으로 공유") → ② AI 앱에 붙여넣기 → ③ AI의 답변(JSON)을 복사 → ④ 아래 "클립보드에서 붙여넣기" → ⑤ "대장에 반영"</div>
    <div class="muted promptLen"></div>
    <div class="row">
      <button type="button" class="shareAi sub" hidden>AI 앱으로 공유</button>
    </div>
    <div class="row">
      <button type="button" class="openAi sub" data-url="https://claude.ai/new">Claude에서 열기</button>
      <button type="button" class="openAi sub" data-url="https://chatgpt.com/">ChatGPT에서 열기</button>
      <button type="button" class="openAi sub" data-url="https://gemini.google.com/app">Gemini에서 열기</button>
    </div>
    <div class="muted">누르면 프롬프트를 복사하고 해당 AI 사이트를 새 탭으로 엽니다. 붙여넣기만 하면 됩니다. 한 곳의 사용 한도가 차면 다른 곳으로 넘어가세요.</div>
    <textarea class="aiPaste" style="min-height:90px" placeholder="여기에 AI 답변을 붙여넣으세요"></textarea>
    <div class="row">
      <button type="button" class="pasteClip sub">클립보드에서 붙여넣기</button>
      <button type="button" class="applyAi">AI 답변을 대장에 반영</button>
      <button type="button" class="addLedger sub">요약 없이 대장에만 추가</button>
    </div>
    <div class="aiMsg muted" style="margin-top:6px"></div>
    <h3 style="font-size:1rem;margin:16px 0 4px">일정 후보</h3>
    <div class="muted evNote">자동 등록되지 않습니다. 내용을 확인·수정한 뒤 "구글 캘린더에 추가"를 누르거나, 체크한 일정을 .ics 파일 하나로 저장해 한 번에 가져오세요.</div>
    <div class="events"></div>
    <div class="row">
      <button type="button" class="sub refind">전사문 수정 후 일정 다시 찾기</button>
      <button type="button" class="sub icsBtn">체크한 일정 .ics 저장</button>
    </div>`;
  card.querySelector("strong").textContent = `${it.kind === "call" ? "통화" : "일반"} · ${it.who ? it.who + " · " : ""}${it.file.name}`;
  card.querySelector(".copyPrompt").textContent = `자유 요약 프롬프트 복사 (${it.kind === "call" ? "통화" : "일반 녹음"})`;
  card.querySelector(".muted").textContent = r.source
    ? `길이 ${r.duration ? fmtDur(r.duration) : "미상"} · ${r.source}` // 불러온 전사문: 이 앱에서 변환한 것이 아니라 속도·모델 정보가 없다
    : `길이 ${fmtDur(r.duration)} · 모델 ${$("model").value} · ${r.device} · 모델 준비 ${(r.loadMs / 1000).toFixed(1)}초 · 변환 ${(r.transcribeMs / 1000).toFixed(1)}초 (실시간의 ${(r.transcribeMs / 1000 / r.duration).toFixed(2)}배)` +
      (r.gpuNote ? ` · ※ ${r.gpuNote}` : "");
  const ta = card.querySelector("textarea");
  ta.value = r.text.trim();
  // 클립보드 접근이 막히면 전사문을 건드리지 않고 별도 상자에 내용을 띄워 직접 복사하게 한다.
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); alert("복사했습니다."); }
    catch {
      let fb = card.querySelector(".fallback");
      if (!fb) {
        fb = document.createElement("textarea");
        fb.className = "fallback"; fb.readOnly = true;
        card.querySelector(".row").after(fb);
      }
      fb.value = text; fb.select();
      alert("자동 복사에 실패했습니다. 아래 상자의 글자를 직접 복사하세요.");
    }
  };
  const maskOn = () => card.querySelector(".mask").checked;
  const safe = (t) => (maskOn() ? maskSensitive(t) : t);
  const exportMd = () => {
    const kindLabel = it.kind === "call" ? "통화 녹음" : "일반 녹음";
    const md = [
      `# ${kindLabel}${it.who ? " - " + it.who : ""}`,
      "",
      `- 파일: ${it.file.name}`,
      `- 기준 일시: ${it.base.replace("T", " ")}`,
      `- 길이: ${fmtDur(r.duration)}`,
      "",
      "## 전사문",
      "",
      safe(ta.value).trim(),
      "",
    ].join("\n");
    const url = URL.createObjectURL(new Blob([md], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = it.file.name.replace(/\.[^.]+$/, "") + ".md";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  card.querySelector(".export").addEventListener("click", exportMd);
  card.querySelector(".copy").addEventListener("click", () => copy(safe(ta.value)));
  card.querySelector(".copyPrompt").addEventListener("click", () =>
    copy(buildPrompt({ kind: it.kind, who: it.who, base: it.base, text: safe(ta.value) })));

  const structured = () => buildStructuredPrompt({ kind: it.kind, who: it.who, base: it.base, text: safe(ta.value) });
  card.querySelector(".copyStructured").addEventListener("click", () => copy(structured()));

  // 전사문이 길면 AI 앱의 입력 한도를 넘을 수 있으므로 길이를 알려 준다(정확한 한도는 앱·요금제마다 달라 확인하지 못했다).
  const LONG_PROMPT = 15000;
  const lenEl = card.querySelector(".promptLen");
  const updateLen = () => {
    const n = structured().length;
    lenEl.textContent = `프롬프트 길이 약 ${n.toLocaleString()}자` +
      (n > LONG_PROMPT ? " — 길어서 AI 앱에서 잘릴 수 있습니다. 전사문을 앞·뒤 절반으로 나눠 각각 요청하거나, 불필요한 부분을 지우고 다시 복사하세요." : "");
  };
  ta.addEventListener("input", updateLen);
  updateLen();

  // 선택한 AI 사이트를 새 탭으로 열고 프롬프트를 복사한다(자동 전송이 아니라 사용자가 붙여넣는다). 창은 사용자 동작 직후 바로 연다.
  card.querySelectorAll(".openAi").forEach((b) => b.addEventListener("click", () => {
    window.open(b.dataset.url, "_blank", "noopener");
    copy(structured());
  }));

  // 폰의 공유 기능으로 AI 앱(ChatGPT 등)에 바로 보낸다. 지원하지 않는 브라우저에서는 버튼을 숨긴다.
  const shareBtn = card.querySelector(".shareAi");
  if (navigator.share) {
    shareBtn.hidden = false;
    shareBtn.addEventListener("click", async () => {
      try { await navigator.share({ text: structured() }); }
      catch (err) { if (err?.name !== "AbortError") copy(structured()); } // 공유가 막히면 복사로 대체
    });
  }

  // AI 답변을 클립보드에서 바로 가져온다(브라우저가 권한을 물으면 허용). 막히면 직접 붙여넣도록 안내한다.
  card.querySelector(".pasteClip").addEventListener("click", async () => {
    try { card.querySelector(".aiPaste").value = await navigator.clipboard.readText(); card.querySelector(".aiMsg").textContent = ""; }
    catch { card.querySelector(".aiMsg").textContent = "클립보드를 읽지 못했습니다. 아래 칸을 길게 눌러 '붙여넣기'를 선택하세요."; }
  });

  const evBox = card.querySelector(".events");
  const refind = () => renderEvents(evBox, parseSchedules(ta.value, parseInputValue(it.base)), ta, it);
  card.querySelector(".refind").addEventListener("click", refind);
  refind();

  // ---- 대장 반영 ----
  const msg = card.querySelector(".aiMsg");
  const showSaved = (created, extra = "") => {
    msg.innerHTML = "";
    msg.append(`${created ? "대장에 새로 추가했습니다." : "이미 있던 기록에 반영했습니다."}${extra} `);
    const go = document.createElement("button");
    go.type = "button"; go.className = "sub"; go.textContent = "대장 보기";
    go.addEventListener("click", () => $("tabLedgerBtn").click());
    msg.append(go);
  };
  const ledgerArgs = (ai) => ({
    file: { name: it.file.name, size: it.file.size, lastModified: it.file.lastModified },
    kind: it.kind, base: it.base, duration: r.duration || null, ai,
  });
  // AI 결과(붙여넣은 답변이든 앱이 직접 받은 답변이든)를 대장에 저장하고 일정 카드를 갱신한다.
  const finishApply = async (ai, tail = "") => {
    const { created } = await saveToLedger(ledgerArgs(ai));
    if (ai.events.length) {
      renderEvents(evBox, ai.events.map(aiEventToCandidate), ta, it);
      card.querySelector(".evNote").textContent = `AI가 정리한 일정입니다(${ai.events.length}건). 내용을 확인한 뒤 등록하세요.`;
    }
    showSaved(created, (ai.events.length ? ` 일정 ${ai.events.length}건을 아래에 표시했습니다.` : "") + tail);
  };
  card.querySelector(".applyAi").addEventListener("click", async () => {
    let ai;
    try { ai = parseAiResult(card.querySelector(".aiPaste").value); }
    catch (err) { msg.textContent = err.message; return; }
    try { await finishApply(ai); }
    catch (err) { msg.textContent = "대장 저장에 실패했습니다: " + err.message; }
  });

  // 앱이 직접 AI(Claude)에 보내 정리한다. SDK는 이 순간에만 불러온다.
  let aiBusy = false;
  const runAi = async ({ auto = false } = {}) => {
    if (aiBusy) return;
    const s = loadAiSettings();
    if (!s.apiKey) { msg.textContent = "AI 자동 정리를 쓰려면 위쪽 'AI 자동 정리 설정'에서 API 키를 저장하세요."; return; }
    if (!ta.value.trim()) { msg.textContent = "전사문이 비어 있어 정리할 내용이 없습니다."; return; }
    // 월 비용 한도: 넘으면 자동 실행은 건너뛰고, 직접 누른 경우에는 확인을 받는다.
    const limit = Number(s.monthlyLimitUsd);
    if (limit > 0) {
      const used = monthSpendUsd(await (await getStore()).getAll());
      if (used >= limit) {
        const note = `이번 달 AI 비용이 설정한 한도($${limit})에 도달했습니다(추정 약 $${used.toFixed(3)}).`;
        if (auto) { msg.textContent = `${note} 자동 정리를 건너뛰었습니다. 이 카드의 "AI로 자동 정리"를 직접 누르면 계속할 수 있습니다.`; return; }
        if (!confirm(`${note}
그래도 계속할까요?`)) return;
      }
    }
    aiBusy = true;
    const btn = card.querySelector(".runAi");
    btn.disabled = true;
    msg.textContent = `${auto ? "자동으로 " : ""}AI가 정리하는 중… (보통 10~40초)`;
    try {
      const { summarizeTranscript } = await import("./ai-client.js");
      const r = await summarizeTranscript({ apiKey: s.apiKey, model: s.model, kind: it.kind, who: it.who, base: it.base, text: ta.value, maskNumbers: s.mask });
      const cost = r.usd == null ? "" : `, 약 $${r.usd.toFixed(3)}`;
      await finishApply({ ...r.ai, meta: { model: r.model, usd: r.usd, inTok: r.usage.input_tokens, outTok: r.usage.output_tokens } }, ` (AI: ${r.model}, 입력 ${r.usage.input_tokens.toLocaleString()}·출력 ${r.usage.output_tokens.toLocaleString()}토큰${cost})`);
    } catch (err) {
      msg.textContent = `AI 정리에 실패했습니다: ${err.message} — 아래의 AI 앱 방식으로도 정리할 수 있습니다.`;
    } finally { aiBusy = false; btn.disabled = false; }
  };
  card.querySelector(".runAi").addEventListener("click", () => runAi());
  card.querySelector(".addLedger").addEventListener("click", async () => {
    try { const { created } = await saveToLedger(ledgerArgs({})); showSaved(created); }
    catch (err) { msg.textContent = "대장 저장에 실패했습니다: " + err.message; }
  });

  // ---- 일정 .ics ----
  card.querySelector(".icsBtn").addEventListener("click", () => {
    const evs = [...evBox.children].filter((c) => c.__get).map((c) => c.__get()).filter((e) => e.included);
    if (!evs.length) { alert("체크한 일정이 없습니다. 일정 카드의 '.ics에 포함'을 체크하세요."); return; }
    downloadBlob(buildIcs(evs), `일정_${it.file.name.replace(/\.[^.]+$/, "")}.ics`, "text/calendar;charset=utf-8");
  });
  $("results").prepend(card);

  // 자동 실행: 사용자가 설정에서 동의하고 키를 저장한 경우에만, 변환이 끝나는 대로 정리한다.
  const s = loadAiSettings();
  if (s.auto && s.consented && s.apiKey) runAi({ auto: true });
  return { card, runAi };
}

function renderEvents(box, events, ta, it) {
  if (!events.length) { box.innerHTML = '<div class="muted" style="margin:8px 0">찾은 일정 후보가 없습니다.</div>'; return; }
  box.replaceChildren(...events.map((ev) => {
    const el = document.createElement("div");
    el.className = "card";
    const startStr = ev.start ? fmtDateTime(ev.start) : `${fmtDate(ev.date)}T00:00`;
    const endStr = ev.end ? fmtDateTime(ev.end) : startStr;
    el.innerHTML = `
      <div class="badge"></div>
      <div class="muted src"></div>
      <div class="notes st-fail" style="font-size:.85rem"></div>
      <label>제목</label><input type="text" class="t" />
      <label><input type="checkbox" class="allday" /> 종일 일정</label>
      <label><input type="checkbox" class="inc" /> .ics 파일에 포함</label>
      <label>시작</label><input type="datetime-local" class="s" />
      <label class="elabel">종료</label><input type="datetime-local" class="e" />
      <label>장소</label><input type="text" class="loc" />
      <div class="row"><a class="link" target="_blank" rel="noopener noreferrer"><button type="button">구글 캘린더에 추가</button></a></div>`;
    el.querySelector(".badge").textContent = ev.confidence === "low" ? "⚠ 확인 필요" : "✓ 비교적 명확";
    el.querySelector(".src").textContent = `근거: ${ev.source}`;
    el.querySelector(".notes").textContent = ev.notes.join(" ");
    const q = (s) => el.querySelector(s);
    q(".t").value = ev.title; q(".allday").checked = ev.allDay;
    q(".inc").checked = ev.confidence === "high"; // 확인 필요 일정은 기본 제외(직접 체크해야 포함)
    q(".s").value = startStr; q(".e").value = endStr; q(".loc").value = ev.location;
    el.__get = () => ({
      title: q(".t").value, start: q(".s").value, end: q(".e").value, allDay: q(".allday").checked,
      location: q(".loc").value, details: ev.source, included: q(".inc").checked,
    });
    const update = () => {
      const all = q(".allday").checked;
      q(".e").hidden = all; q(".elabel").hidden = all;
      if (!q(".s").value) return;
      q(".link").href = buildGcalUrl({
        title: q(".t").value, start: q(".s").value, end: q(".e").value || q(".s").value,
        allDay: all, details: ev.source, location: q(".loc").value,
      });
    };
    el.querySelectorAll("input").forEach((i) => i.addEventListener("input", update));
    update();
    return el;
  }));
}
