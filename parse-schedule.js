// 한국어 전사문에서 일정 후보를 규칙 기반으로 뽑는다.
// 기준 일시(녹음 시작, KST)를 정수로 받아 모든 날짜를 정수 연산으로 계산한다.
// 원칙: 확신이 없으면 confidence "low" + notes로 사용자에게 확인을 요구한다. 자동 등록은 하지 않는다.

import { addDays, addMinutes, compareDate, daysInMonth, weekday } from "./datecalc.js";

const WD = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };
const KNUM = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12 };
const KNUM_RE = "열두|열한|다섯|여섯|일곱|여덟|아홉|열|한|두|세|네";
const PART_DEFAULT = { 아침: 9, 점심: 12, 저녁: 18 };

const TIME_RE = new RegExp(
  `(?<!\\d)(오전|오후|아침|낮|점심|저녁|밤|새벽)?\\s*(\\d{1,2}|${KNUM_RE})\\s*시(?!간|작|설|청|내|도|민|험|대|장|기|각|행)` +
    `(?:\\s*(반)|\\s*(\\d{1,2})\\s*분)?\\s*(쯤|경|정도)?`,
  "g",
);

export function splitSentences(text) {
  const out = [];
  for (const chunk of text.split(/(?<=[.!?。])\s*|\n+/)) {
    const s = chunk.trim();
    if (!s) continue;
    if (s.length > 100) out.push(...s.split(/(?<=[요다죠까니])\s+/).map((x) => x.trim()).filter(Boolean));
    else out.push(s);
  }
  return out;
}

function overlaps(spans, a, b) {
  return spans.some(([s, e]) => a < e && b > s);
}

// ---- 날짜 ----
function findDates(sentence, base) {
  const hits = [];
  const spans = [];
  const add = (m, resolve) => {
    const a = m.index, b = m.index + m[0].length;
    if (overlaps(spans, a, b)) return;
    const r = resolve(m);
    if (!r) return;
    spans.push([a, b]);
    hits.push({ index: a, end: b, notes: [], ...r });
  };
  const run = (re, fn) => { for (const m of sentence.matchAll(re)) add(m, fn); };
  const baseDate = { y: base.y, mo: base.mo, d: base.d };
  const bw = weekday(baseDate);

  run(/(이번|다음|다다음)\s*주\s*([월화수목금토일])\s*요일/g, (m) => {
    const k = { 이번: 0, 다음: 1, 다다음: 2 }[m[1]];
    const monday = addDays(baseDate, -((bw + 6) % 7));
    let target = addDays(monday, 7 * k + ((WD[m[2]] + 6) % 7));
    const notes = [];
    if (k === 0 && compareDate(target, baseDate) < 0) {
      target = addDays(target, 7);
      notes.push("'이번 주'가 이미 지난 날이라 다음 주로 계산했습니다.");
    }
    return { date: target, notes };
  });
  // 요일이 오인식된 경우("다음 주 하여일")에도 주 단위 정보는 살려 확인을 요구한다.
  run(/(이번|다음|다다음)\s*주(?!\s*[월화수목금토일]\s*요일)/g, (m) => {
    const k = { 이번: 0, 다음: 1, 다다음: 2 }[m[1]];
    const monday = addDays(addDays(baseDate, -((bw + 6) % 7)), 7 * k);
    return { date: monday, notes: ["요일을 인식하지 못해 그 주 월요일로 두었습니다. 요일을 확인하세요."], low: true };
  });
  run(/다음\s*달\s*(\d{1,2})\s*일/g, (m) => {
    const mo = base.mo === 12 ? 1 : base.mo + 1;
    const y = base.mo === 12 ? base.y + 1 : base.y;
    const d = +m[1];
    return d >= 1 && d <= daysInMonth(y, mo) ? { date: { y, mo, d } } : null;
  });
  run(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g, (m) => {
    const mo = +m[1], d = +m[2];
    if (mo < 1 || mo > 12 || d < 1) return null;
    let y = base.y;
    if (d > daysInMonth(y, mo)) return null;
    if (compareDate({ y, mo, d }, baseDate) < 0) y += 1;
    return { date: { y, mo, d } };
  });
  run(/(\d{1,3})\s*일\s*(?:뒤|후)/g, (m) => ({ date: addDays(baseDate, +m[1]) }));
  run(/내일\s*모레|모레|글피|내일|오늘/g, (m) => {
    const off = { 오늘: 0, 내일: 1, 모레: 2, 내일모레: 2, 글피: 3 }[m[0].replace(/\s+/g, "")];
    const notes = [];
    if (base.hh < 4 && (off === 0 || off === 1)) notes.push("자정 직후 통화라 '오늘/내일'이 어느 날인지 확인이 필요합니다.");
    return { date: addDays(baseDate, off), notes, low: notes.length > 0 };
  });
  run(/(?<![가-힣\d])([월화수목금토일])\s*요일/g, (m) => {
    const delta = (WD[m[1]] - bw + 7) % 7 || 7;
    return { date: addDays(baseDate, delta) };
  });
  run(/(?<![\d월])(\d{1,2})\s*일(?![\d간요차])/g, (m) => {
    const d = +m[1];
    if (d < 1 || d > 31) return null;
    let y = base.y, mo = base.mo;
    if (d < base.d || d > daysInMonth(y, mo)) {
      mo = mo === 12 ? 1 : mo + 1;
      if (mo === 1) y += 1;
      if (d > daysInMonth(y, mo)) return null;
    }
    return { date: { y, mo, d } };
  });

  hits.sort((a, b) => a.index - b.index);
  return { hits, spans };
}

// ---- 시각 ----
function resolveHour(mer, h) {
  if (h > 24) return null;
  if (h >= 13) return { hour: h % 24, ambiguous: false };
  if (mer === "오전" || mer === "아침" || mer === "새벽") return { hour: h === 12 ? 0 : h, ambiguous: false };
  if (mer === "오후" || mer === "저녁") return { hour: h === 12 ? 12 : h + 12, ambiguous: false };
  if (mer === "낮" || mer === "점심") return { hour: h <= 6 ? h + 12 : h, ambiguous: false };
  if (mer === "밤") return { hour: h === 12 ? 0 : h < 12 ? h + 12 : h, ambiguous: false };
  // 오전/오후 표현 없음: 업무시간 가정(1~6시=오후, 7~11시=오전)
  if (h === 12) return { hour: 12, ambiguous: true };
  return { hour: h <= 6 ? h + 12 : h, ambiguous: true };
}

function findTimes(sentence) {
  const times = [];
  for (const m of sentence.matchAll(TIME_RE)) {
    const h = /^\d+$/.test(m[2]) ? +m[2] : KNUM[m[2]];
    const r = resolveHour(m[1], h);
    if (!r) continue;
    const mi = m[3] ? 30 : m[4] ? +m[4] : 0;
    if (mi > 59) continue;
    times.push({
      index: m.index, end: m.index + m[0].length,
      hh: r.hour, mi, ambiguous: r.ambiguous, approx: Boolean(m[5]),
    });
  }
  return times;
}

function makeTitle(sentence, spans) {
  let s = "";
  let pos = 0;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    s += sentence.slice(pos, a) + " ";
    pos = b;
  }
  s += sentence.slice(pos);
  s = s.replace(/^[\s,.에는은도이가의부터까지]+/, "").replace(/^(?:라도|든지|든)\s+/, "").replace(/\s+/g, " ").replace(/[.!?。\s]+$/, "").trim();
  return (s.length >= 2 ? s : "일정").slice(0, 30);
}

function findLocation(sentence) {
  const m = sentence.match(/([가-힣A-Za-z0-9]{2,12}(?:\s[가-힣A-Za-z0-9]{2,12})?)에서/);
  return m ? m[1] : "";
}

// base: {y, mo, d, hh, mi}. 반환: [{title,date,start,end,allDay,location,source,confidence,notes}]
export function parseSchedules(text, base) {
  const results = [];
  const seen = new Set();

  for (const sentence of splitSentences(text)) {
    const { hits: dates, spans } = findDates(sentence, base);
    const allTimes = findTimes(sentence).filter((t) => !overlaps(spans, t.index, t.end));
    const date = dates[0];

    // 날짜 표현 없이 '아침/점심/저녁'만 있는 문장은 소음이 많아 제외한다.
    let times = allTimes;
    if (!date && times.length === 0) continue;

    const notes = [...(date?.notes || [])];
    let low = Boolean(date?.low);
    const usedSpans = [...spans.filter(([a]) => dates.some((d) => d.index === a))];
    if (times.length) usedSpans.push(...times.map((t) => [t.index, t.end]));

    let dayDate = date?.date;
    if (!dayDate) {
      dayDate = { y: base.y, mo: base.mo, d: base.d };
      notes.push("날짜 표현이 없어 기준일로 두었습니다. 날짜를 확인하세요.");
      low = true;
    }

    let start = null, end = null, allDay = false;
    if (times.length) {
      const t = times[0];
      start = { ...dayDate, hh: t.hh, mi: t.mi };
      const t2 = times[1];
      const between = t2 ? sentence.slice(t.end, t2.index) : "";
      if (t2 && /부터|~|-|에서|까지/.test(between + sentence.slice(t2.end, t2.end + 3)) &&
          (t2.hh * 60 + t2.mi) > (t.hh * 60 + t.mi)) {
        end = { ...dayDate, hh: t2.hh, mi: t2.mi };
      } else {
        end = addMinutes(start, 60);
      }
      if (t.ambiguous) { notes.push("오전/오후 확인 필요 (업무시간 기준으로 가정했습니다)."); low = true; }
      if (t.approx) { notes.push("'쯤/경/정도' 표현이라 정확한 시각이 아닐 수 있습니다."); low = true; }
    } else {
      const part = Object.keys(PART_DEFAULT).find((k) => sentence.includes(k));
      if (part) {
        start = { ...dayDate, hh: PART_DEFAULT[part], mi: 0 };
        end = addMinutes(start, 60);
        notes.push(`'${part}' 표현이라 ${PART_DEFAULT[part]}시로 가정했습니다.`);
        low = true;
      } else {
        allDay = true;
        notes.push("시각 없이 날짜만 있습니다. 실제 일정이 맞는지 확인하세요.");
        low = true;
        if (/오늘\s*중|까지/.test(sentence)) notes.push("마감 표현일 수 있습니다.");
      }
    }

    // "내일이라도", "모레든지"처럼 날짜 바로 뒤에 가정·양보 어미가 붙으면 실제 약속이 아닌 요청/가정일 가능성이 높다.
    if (date && /^\s*(?:이?라도|이?든지|이?든)/.test(sentence.slice(date.end, date.end + 5))) {
      notes.push("'-라도/-든지' 표현이라 확정된 일정이 아니라 요청·가정일 수 있습니다.");
      low = true;
    }

    const key = `${dayDate.y}-${dayDate.mo}-${dayDate.d}-${start ? start.hh + ":" + start.mi : "all"}`;
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      title: makeTitle(sentence, usedSpans),
      date: dayDate,
      start, end, allDay,
      location: findLocation(sentence),
      source: sentence,
      confidence: low ? "low" : "high",
      notes,
    });
  }
  return results;
}
