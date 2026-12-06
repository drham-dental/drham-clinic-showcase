/** 이 PC 가 호출 대상인지(체어 이름·자리·진료실) */
import type { PcKind } from '../todo/api';

export function matchesCall(
  ring: { chair: string | null; toDeviceId: string | null; fromDeviceId: string },
  me: { deviceId: string | null; myChair: string | null; kind: PcKind },
): boolean {
  if (ring.fromDeviceId && me.deviceId && ring.fromDeviceId === me.deviceId) return false;
  if (ring.toDeviceId && me.deviceId && ring.toDeviceId === me.deviceId) return true;
  if (ring.chair && me.myChair && ring.chair === me.myChair) return true;
  // 체어 호출 → 진료실 PC 에도(어시가 받음)
  if (ring.chair && me.kind === '진료실') return true;
  return false;
}
