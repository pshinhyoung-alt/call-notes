// 전화번호·계좌번호 형식만 보수적으로 가린다. 날짜·시각·금액·호수는 건드리지 않는다.
// 한계: 음성 인식이 번호를 한글("공일공 …")로 적으면 잡지 못한다. 완벽한 보호가 아니라 보조 수단이다.

const PHONE_HYPHEN = /(?<!\d)0\d{1,2}-\d{3,4}-\d{4}(?!\d)/g;
const PHONE_PLAIN = /(?<!\d)01[016-9]\d{7,8}(?!\d)/g;
const ACCOUNT = /(?<!\d)\d{2,6}(?:-\d{2,8}){2,3}(?!\d)/g;

export function maskSensitive(text) {
  return text
    .replace(PHONE_HYPHEN, "[전화번호]")
    .replace(PHONE_PLAIN, "[전화번호]")
    .replace(ACCOUNT, (m) => {
      const digits = m.replace(/\D/g, "").length;
      if (digits < 10 || /^\d{4}-\d{2}-\d{2}$/.test(m)) return m; // 날짜·짧은 번호는 제외
      return "[계좌번호]";
    });
}
