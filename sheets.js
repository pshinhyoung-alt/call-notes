// 구글 시트로 보내기(선택 기능). 사용자가 직접 만든 Google Apps Script 웹 앱 주소로만 보낸다. 설정하기 전에는 아무것도 전송하지 않는다.
// 같은 통화(파일명)는 새 줄이 아니라 기존 줄을 갱신하므로 여러 번 보내도 중복되지 않는다.
import { COLUMNS, toRows } from "./export.js";

// 개인 계정(/macros/s/ID/exec)과 구글 워크스페이스(/a/macros/도메인/s/ID/exec) 주소만 허용한다. 엉뚱한 주소로 개인정보가 나가는 것을 막는다.
const SHEET_URL_RE = /^https:\/\/script\.google\.com\/(?:a\/macros\/[A-Za-z0-9.-]+|macros)\/s\/[A-Za-z0-9_-]+\/exec$/;
export const isValidSheetUrl = (u) => SHEET_URL_RE.test(String(u || "").trim());

export function makeToken(len = 24) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => chars[b % chars.length]).join("");
}

// 사용자가 시트의 Apps Script에 붙여 넣는 코드. TOKEN은 앱 설정과 같은 값이어야 한다.
export const appsScriptCode = (token) => `// call-notes 통화 대장 받기 (이 시트에만 기록합니다)
const TOKEN = ${JSON.stringify(token)};
const SHEET_NAME = "통화대장";

function doGet() {
  return reply({ ok: true, message: "call-notes 시트 연결이 준비되었습니다" });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const body = JSON.parse(e.postData.contents);
    if (body.token !== TOKEN) return reply({ ok: false, error: "토큰이 맞지 않습니다" });
    const header = body.header, rows = body.rows;
    if (!Array.isArray(header) || !Array.isArray(rows)) return reply({ ok: false, error: "요청 형식이 올바르지 않습니다" });
    const keyCol = header.indexOf("파일명");
    if (keyCol < 0) return reply({ ok: false, error: "파일명 열이 없습니다" });

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(SHEET_NAME);
    if (!sh) {
      sh = ss.insertSheet(SHEET_NAME);
      sh.getRange(1, 1, sh.getMaxRows(), header.length).setNumberFormat("@"); // 번호 앞자리 0과 날짜 문자열을 그대로 보존
      sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight("bold").setBackground("#dce6f8");
      sh.setFrozenRows(1);
      sh.setFrozenColumns(2);
    }
    const existing = sh.getRange(1, 1, 1, header.length).getValues()[0].map(String);
    if (existing.join("|") !== header.join("|")) {
      return reply({ ok: false, error: "시트의 열 구성이 앱과 다릅니다. '" + SHEET_NAME + "' 탭 이름을 바꾸거나 지운 뒤 다시 보내세요." });
    }

    const last = sh.getLastRow();
    const keys = last > 1 ? sh.getRange(2, keyCol + 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    const rowOf = {};
    keys.forEach(function (k, i) { rowOf[k] = i + 2; });

    let updated = 0;
    const fresh = [];
    const freshAt = {};
    rows.forEach(function (row) {
      const k = String(row[keyCol]);
      if (rowOf[k]) {
        sh.getRange(rowOf[k], 1, 1, header.length).setNumberFormat("@").setValues([row]);
        updated++;
      } else if (freshAt[k] !== undefined) {
        fresh[freshAt[k]] = row; // 같은 보내기 안에서 같은 통화가 두 번 오면 마지막 것만 쓴다
      } else {
        freshAt[k] = fresh.length;
        fresh.push(row);
      }
    });
    if (fresh.length) {
      const start = last + 1;
      const need = start + fresh.length - 1;
      if (need > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
      sh.getRange(start, 1, fresh.length, header.length).setNumberFormat("@").setValues(fresh);
    }
    return reply({ ok: true, added: fresh.length, updated: updated });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
`;

const post = (fetchImpl, url, payload, extra = {}) =>
  fetchImpl(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload), redirect: "follow", ...extra });

// 한 번 요청. 구글이 응답 헤더(CORS)를 막아 응답을 못 읽는 경우에는 응답 확인 없이 한 번 더 보낸다(같은 통화는 갱신이라 중복되지 않는다).
async function sendChunk(fetchImpl, url, payload) {
  let res;
  try {
    res = await post(fetchImpl, url, payload);
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
    try { await post(fetchImpl, url, payload, { mode: "no-cors" }); }
    catch { throw new Error("네트워크에 연결할 수 없거나 주소가 올바르지 않습니다."); }
    return { unconfirmed: true };
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error("구글에서 JSON이 아닌 응답이 왔습니다. 웹 앱 배포 설정이 '액세스: 모든 사용자'인지, 주소가 /exec로 끝나는지 확인하세요."); }
  if (!data.ok) throw new Error(data.error || "시트에서 오류가 났습니다.");
  return data;
}

// records: 대장 기록 배열. 반환: {added, updated, unconfirmed(응답을 확인하지 못한 건수)}
export async function sendToSheet({ url, token, records, fetchImpl = (...a) => fetch(...a), chunk = 150 }) {
  if (!isValidSheetUrl(url)) throw new Error("주소가 올바르지 않습니다. https://script.google.com/macros/s/…/exec 형식이어야 합니다.");
  if (!token) throw new Error("토큰을 입력하세요.");
  const header = COLUMNS.map((c) => c[0]);
  const rows = toRows(records).slice(1);
  const out = { added: 0, updated: 0, unconfirmed: 0 };
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const r = await sendChunk(fetchImpl, url.trim(), { token, header, rows: part });
    if (r.unconfirmed) out.unconfirmed += part.length;
    else { out.added += r.added || 0; out.updated += r.updated || 0; }
  }
  return out;
}

// ---- 설정(이 기기의 브라우저에만 저장) ----
const KEY = "call-notes:sheets";
export function loadSheetSettings() {
  try { return JSON.parse(localStorage.getItem(KEY)) || { url: "", token: "" }; } catch { return { url: "", token: "" }; }
}
export function saveSheetSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch { return false; }
}
export function clearSheetSettings() {
  try { localStorage.removeItem(KEY); } catch { /* 저장소를 못 쓰면 지울 것도 없다 */ }
}
