// 시간대에 영향받지 않는 정수 기반 날짜 계산 (Date 객체를 쓰지 않는다).
// 날짜는 {y, mo, d}, 일시는 {y, mo, d, hh, mi}로 다룬다.

export function daysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function civilFromDays(z) {
  z += 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), mo: m, d };
}

// 0=일, 1=월 … 6=토
export const weekday = ({ y, mo, d }) => (((daysFromCivil(y, mo, d) + 4) % 7) + 7) % 7;

export const addDays = ({ y, mo, d }, n) => civilFromDays(daysFromCivil(y, mo, d) + n);

export const daysInMonth = (y, mo) =>
  civilFromDays(daysFromCivil(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, 1) - 1).d;

export const compareDate = (a, b) => daysFromCivil(a.y, a.mo, a.d) - daysFromCivil(b.y, b.mo, b.d);

export function addMinutes({ y, mo, d, hh, mi }, minutes) {
  const total = daysFromCivil(y, mo, d) * 1440 + hh * 60 + mi + minutes;
  const day = Math.floor(total / 1440);
  const rest = total - day * 1440;
  return { ...civilFromDays(day), hh: Math.floor(rest / 60), mi: rest % 60 };
}

const pad = (n) => String(n).padStart(2, "0");
export const fmtDate = ({ y, mo, d }) => `${y}-${pad(mo)}-${pad(d)}`;
export const fmtDateTime = (p) => `${fmtDate(p)}T${pad(p.hh)}:${pad(p.mi)}`;

// "YYYY-MM-DDTHH:mm" 또는 "YYYY-MM-DD" → 정수 부분
export function parseInputValue(s) {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return null;
  return { y: +m[1], mo: +m[2], d: +m[3], hh: +(m[4] ?? 0), mi: +(m[5] ?? 0) };
}
