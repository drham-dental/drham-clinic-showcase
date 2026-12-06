// 로그에서 개인정보 가리기(Concept 부록 B7-35, ToDo 4.1): PIN·비밀번호·OTP·생년월일·주소·쿠키·토큰.
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-dental-reports-assertion"]',
  'res.headers["x-dental-reports-assertion"]',
  'res.headers["set-cookie"]',
  '*.pin',
  '*.password',
  '*.newPassword',
  '*.currentPassword',
  '*.otp',
  '*.recoveryCode',
  '*.token',
  '*.birthDate',
  '*.birth_date',
  '*.address',
  '*.patient_name',
  '*.patientName',
  '*.mac',
  '*.holidayApiKey',
  '*.serviceKey',
  'body',
];

/** 에러 기록에 넣기 전에 숫자열(PIN 등)·이메일·날짜·내부 id를 가린다. */
export function scrub(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[id]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[이메일]')
    .replace(/\d{4}-\d{2}-\d{2}/g, '[날짜]')
    .replace(/\d{4,}/g, '[숫자]')
    .slice(0, 500);
}
