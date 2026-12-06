// 오늘 동선 엑셀(원장님 2026-11-06): 19:00(서울) 이후 대표원장 동선이 모두 귀가하면 서버 안에만 만든다.
// 내려받기는 원장 기기에서만. 환자 이름이 들어가므로 밖으로 보내지 않는다. 파일은 30일 뒤 지운다.
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildXlsx } from '../xlsx.js';
import { clinicDay, dayMinusDays, type RoundItem } from './store.js';

export const EXPORT_KEEP_DAYS = 30;
export const PRIMARY_DOCTOR_LABEL = '대표원장';
export const SECOND_DOCTOR_FALLBACK = '2번째 원장';
export const EXPORT_HEADERS = ['담당 원장', '이름', '진료 내용', '접수시간', '진료 마무리 시간', '귀가 시간'] as const;
const FILE_RE = /^rounds-(\d{4}-\d{2}-\d{2})\.xlsx$/;

const seoulYmdHm = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});
const seoulHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' });

export const formatStamp = (iso: string | null | undefined) => {
  if (!iso) return '';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? seoulYmdHm.format(new Date(t)).replace('T', ' ').slice(0, 16) : '';
};

export function isAfterExportHour(ms: number): boolean {
  return Number(seoulHour.format(new Date(ms))) >= 19;
}

export function exportFileName(day: string): string {
  return `rounds-${day}.xlsx`;
}

/** 대표원장(doctorStaffId 없음) 줄이 하나 이상 있고 모두 귀가했으며, 지금이 19:00(서울) 이후 */
export function shouldExport(items: RoundItem[], now: number): boolean {
  if (!isAfterExportHour(now)) return false;
  const primary = items.filter((i) => !i.doctorStaffId);
  return primary.length > 0 && primary.every((i) => !!i.homeAt);
}

export type ExportRow = {
  doctor: string;
  name: string;
  text: string;
  receptionAt: string;
  doneAt: string;
  homeAt: string;
};

export function exportRows(items: RoundItem[], secondId: string | null, secondLabel: string): ExportRow[] {
  const included = items.filter((i) => !i.doctorStaffId || (secondId && i.doctorStaffId === secondId));
  const rank = (i: RoundItem) => (!i.doctorStaffId ? 0 : 1);
  return [...included]
    .sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((i) => ({
      doctor: i.doctorStaffId ? secondLabel : PRIMARY_DOCTOR_LABEL,
      name: i.patientName ?? '',
      text: i.text,
      receptionAt: formatStamp(i.receptionAt),
      doneAt: formatStamp(i.doneAt),
      homeAt: formatStamp(i.homeAt),
    }));
}

export type ExportDeps = { dir: string; now?: () => number; keepDays?: number };

export class RoundsExporter {
  constructor(private readonly opts: ExportDeps) {}
  private now() {
    return this.opts.now ? this.opts.now() : Date.now();
  }
  private day() {
    return clinicDay(this.now());
  }
  filePath(day = this.day()): string {
    return path.join(this.opts.dir, exportFileName(day));
  }

  async maybeWrite(input: { items: RoundItem[]; secondId: string | null; secondLabel: string }): Promise<string | null> {
    if (!shouldExport(input.items, this.now())) return null;
    const rows = exportRows(input.items, input.secondId, input.secondLabel);
    const buf = buildXlsx([{
      name: '동선',
      rows: [ [...EXPORT_HEADERS], ...rows.map((r) => [r.doctor, r.name, r.text, r.receptionAt, r.doneAt, r.homeAt]) ],
      widths: [14, 12, 24, 18, 18, 18],
    }]);
    await mkdir(this.opts.dir, { recursive: true });
    const dest = this.filePath();
    const tmp = `${dest}.tmp`;
    await writeFile(tmp, buf, { mode: 0o600 });
    await rename(tmp, dest);
    await this.purgeOld();
    return dest;
  }

  async readToday(): Promise<{ name: string; buf: Buffer } | null> {
    const name = exportFileName(this.day());
    try {
      return { name, buf: await readFile(path.join(this.opts.dir, name)) };
    } catch {
      return null;
    }
  }

  /** 파일 이름 날짜가 오늘−keepDays 보다 이전이면 지운다 */
  async purgeOld(): Promise<number> {
    const cutoff = dayMinusDays(this.day(), this.opts.keepDays ?? EXPORT_KEEP_DAYS);
    let n = 0;
    let names: string[] = [];
    try {
      names = await readdir(this.opts.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      const m = name.match(FILE_RE);
      if (!m || m[1]! >= cutoff) continue;
      try {
        await unlink(path.join(this.opts.dir, name));
        n += 1;
      } catch { /* 지우는 중 없어져도 됨 */ }
    }
    return n;
  }
}
