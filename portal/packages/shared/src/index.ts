// 화면(apps/web)과 서버(apps/api)가 함께 쓰는 공통 타입.
// 입력 검증 스키마(Zod)는 서버 기능 단계(ToDo 4장)에서 추가합니다.

/** 사용자 역할 (Concept §3.1). 관리자는 원장 1인. */
export const ROLES = ['owner', 'desk', 'staff'] as const;
export type Role = (typeof ROLES)[number];

/** 고용형태 (Concept §7.3). */
export const EMPLOYMENT_TYPES = ['regular', 'part_time', 'fixed_term'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
