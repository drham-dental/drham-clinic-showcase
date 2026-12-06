// 지금 이 브라우저(기기)와 로그인한 사람. 서버 /api/auth/me 가 기준이다.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from './api';

export type Purpose = 'kiosk' | 'desk' | 'owner' | 'station' | 'display';
export interface Me {
  device: { id: string; name: string; purpose: Purpose; location: string | null; reportsRole: 'lab' | 'desk' | 'staff' | null } | null;
  account: null | {
    role: 'owner' | 'desk' | 'staff';
    staffId: string | null;
    name: string | null;
    loginId: string | null;
    setupComplete: boolean;
    pinIsInitial?: boolean;
    /** 직원 PIN 종류(digit4·digit6·alnum) */
    pinKind?: 'digit4' | 'digit6' | 'alnum';
    /** 이 기기·이 계정의 무조작 자동 로그아웃(초, 0 = 없음) — 서버가 기기 용도 + 계정 역할로 정함(개인 직원 로그인은 모든 자리) */
    idleSeconds?: number;
    /** 중간관리자 메뉴(개인 직원 로그인 + 플래그, 어느 기기든 — 2026-12-01). 판단은 서버 한 곳(leave-roles.ts) */
    leaveManager?: boolean;
    setup?: { passwordChanged: boolean; otpRegistered: boolean; unusedRecoveryCodes: number; complete: boolean };
  };
}

export interface PreviewInfo {
  mode: 'preview';
  dataKind: string | null;
  logins: { owner: { loginId: string; password: string; note: string }; desk: { loginId: string; password: string }; staffPin: string };
}

/** 기기 확인이 안 되면(미등록) null */
export function useMe() {
  return useQuery<Me | null>({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await get<Me>('/api/auth/me');
      } catch (e) {
        if ((e as { code?: string }).code === 'unregistered_device') return null;
        throw e;
      }
    },
    staleTime: 10_000,
  });
}

/** 미리보기 서버면 로그인 정보(가짜), 운영이면 null */
export function usePreview() {
  return useQuery<PreviewInfo | null>({
    queryKey: ['preview'],
    queryFn: async () => {
      try {
        return await get<PreviewInfo>('/api/preview/info');
      } catch {
        return null;
      }
    },
    staleTime: Infinity,
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useCallback(async () => {
    try {
      await post('/api/auth/logout');
    } finally {
      qc.clear();
    }
  }, [qc]);
}

/** 기기 종류별 무조작 자동 로그아웃 기본값(서버가 /api/auth/me의 idleSeconds로 원장 설정값을 알려 주면 그것이 우선, P6).
 *  0 = 없음. 2026-10-24 원장 결정: 원장실·데스크 0, 진료실·체어 PC 개인 로그인 60초, 출퇴근 태블릿 60초(최대 12시간은 서버가) */
export const IDLE_SECONDS: Record<Purpose, number> = { kiosk: 60, station: 60, desk: 0, owner: 0, display: 60 };

// ── 토스트 ────────────────────────────────────────────────
const ToastCtx = createContext<(msg: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = window.setTimeout(() => setMsg(null), 2600);
    return () => window.clearTimeout(t);
  }, [msg]);
  return (
    <ToastCtx.Provider value={setMsg}>
      {children}
      {msg && (
        <div className="toast" role="status">
          {msg}
        </div>
      )}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);
