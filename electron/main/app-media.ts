import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
import { APP_MEDIA_SCHEME, parseAppMediaPath } from '../../shared/ipc';

/**
 * app-media:// 自定义媒体协议（M0 DESK-02）
 *
 * 目的：替代 file:// 直接读取素材，支持 HTTP Range（206），
 * 让 10GB 级长视频按需读取，并避免 file:// 下 Range/缓存行为不可控。
 * 细节验证属 POC-01（M0）/ MED-06（M1）：本文件只提供最小可用实现。
 *
 * 安全边界：只允许读取通过 allowMediaPaths() 显式登记过的文件（M1 在素材导入时登记）。
 */

const MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** 允许通过 app-media:// 读取的文件白名单 */
const allowedPaths = new Set<string>();

/** 登记允许读取的素材（M1 素材导入时调用） */
export function allowMediaPaths(paths: string[]): void {
  for (const path of paths) allowedPaths.add(path);
}

/** 必须在 app ready 之前调用：声明协议特权 */
export function registerAppMediaSchemePrivilege(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
  ]);
}

function mimeOf(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function notSatisfiable(size: number): Response {
  return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
}

/** 必须在 app ready 之后调用：注册协议处理器 */
export function handleAppMediaProtocol(): void {
  protocol.handle(APP_MEDIA_SCHEME, async (request) => {
    const filePath = parseAppMediaPath(request.url);
    if (!filePath || !allowedPaths.has(filePath)) {
      return new Response('Forbidden', { status: 403 });
    }

    let size: number;
    try {
      const info = await stat(filePath);
      if (!info.isFile()) return new Response('Not Found', { status: 404 });
      size = info.size;
    } catch {
      return new Response('Not Found', { status: 404 });
    }

    const baseHeaders: Record<string, string> = {
      'Content-Type': mimeOf(filePath),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };

    const rangeHeader = request.headers.get('Range');
    if (!rangeHeader) {
      const stream = createReadStream(filePath);
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(size) },
      });
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) return notSatisfiable(size);
    const [, startRaw, endRaw] = match;

    let start: number;
    let end: number;
    if (startRaw === '' && endRaw === '') return notSatisfiable(size);
    if (startRaw === '') {
      // 后缀范围：bytes=-N
      const suffix = Number(endRaw);
      if (!Number.isFinite(suffix) || suffix <= 0) return notSatisfiable(size);
      start = Math.max(size - suffix, 0);
      end = size - 1;
    } else {
      start = Number(startRaw);
      end = endRaw === '' ? size - 1 : Math.min(Number(endRaw), size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      return notSatisfiable(size);
    }

    const stream = createReadStream(filePath, { start, end });
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${size}`,
      },
    });
  });
}
