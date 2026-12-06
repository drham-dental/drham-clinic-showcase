// 출퇴근 사진 확인 (docs/legal-check.md '출퇴근 사진 촬영' 앱 규칙 5, 얼굴인식 금지).
// 저해상도 정지 이미지 1장만 받는다: JPEG 또는 WebP, 640×480 이하, 200KB 이하.
// 파일 머리(헤더)만 읽어 형식과 크기를 확인한다. 얼굴 검출·특징 추출 같은 처리는 하지 않는다.

export const PHOTO_MAX_BYTES = 200_000;
export const PHOTO_MAX_WIDTH = 640;
export const PHOTO_MAX_HEIGHT = 480;

export interface ImageInfo {
  contentType: 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
}

/** JPEG: SOF(Start Of Frame) 표지에서 가로·세로를 읽는다 */
function jpegSize(buf: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1]!;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    // SOF0~SOF15 (DHT=C4, JPG=C8, DAC=CC 제외)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/** WebP: VP8(손실)·VP8L(무손실)·VP8X(확장) 머리에서 가로·세로를 읽는다 */
function webpSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const b = buf.readUInt32LE(21);
    return { width: (b & 0x3fff) + 1, height: ((b >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  return null;
}

/** 형식·크기를 확인한다. 문제가 있으면 쉬운 한국어 사유를 담은 오류 */
export function inspectPhoto(buf: Buffer): ImageInfo {
  if (buf.length === 0) throw new PhotoError('사진이 비어 있습니다.');
  if (buf.length > PHOTO_MAX_BYTES) throw new PhotoError(`사진이 너무 큽니다(${Math.round(buf.length / 1000)}KB). 200KB 이하만 저장합니다.`);
  let info: ImageInfo | null = null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    const s = jpegSize(buf);
    if (s) info = { contentType: 'image/jpeg', ...s };
  } else if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const s = webpSize(buf);
    if (s) info = { contentType: 'image/webp', ...s };
  }
  if (!info || info.width < 1 || info.height < 1) throw new PhotoError('JPEG 또는 WebP 사진만 저장합니다.');
  if (info.width > PHOTO_MAX_WIDTH || info.height > PHOTO_MAX_HEIGHT) {
    throw new PhotoError(`사진 해상도가 큽니다(${info.width}×${info.height}). 640×480 이하 저해상도만 저장합니다.`);
  }
  return info;
}

export class PhotoError extends Error {
  override name = 'PhotoError';
}
