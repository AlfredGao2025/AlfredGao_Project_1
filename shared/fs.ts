/**
 * 跨平台文件系统解析（EXP-02 / EXP-06）
 *
 * 主进程只负责执行系统命令，具体输出解析放在 shared 层，便于单元测试。
 * 解析失败时返回 undefined，由上层按“未知文件系统”给出兜底提示。
 */

/** Windows 路径 → 盘符根（C:\），UNC 路径返回 undefined */
export function windowsDriveRoot(dir: string): string | undefined {
  const match = /^([A-Za-z]):[\\/]/.exec(dir);
  return match ? `${match[1].toUpperCase()}:\\` : undefined;
}

/** Linux `df -T -P <dir>`：最后一行的第 2 列为文件系统类型 */
export function parseDfFilesystemType(stdout: string): string | undefined {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) return undefined;
  const fields = lines[lines.length - 1].split(/\s+/);
  return fields.length >= 2 ? fields[1] : undefined;
}

/** Windows PowerShell `Get-CimInstance Win32_LogicalDisk` 的 JSON 输出 */
export function parseWindowsLogicalDisk(
  stdout: string,
): { fileSystem?: string; driveType?: number } | undefined {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    const item = Array.isArray(parsed) ? (parsed[0] as Record<string, unknown>) : (parsed as Record<string, unknown>);
    if (!item || typeof item !== 'object') return undefined;
    const fileSystem = typeof item.FileSystem === 'string' ? item.FileSystem : undefined;
    const driveType = typeof item.DriveType === 'number' ? item.DriveType : undefined;
    return { fileSystem, driveType };
  } catch {
    return undefined;
  }
}

/** Windows `fsutil fsinfo volumeinfo C:` 的兜底解析（兼容中英文输出） */
export function parseFsutilFileSystem(stdout: string): string | undefined {
  const named = /(?:File System Name|文件系统名)\s*[:：]\s*([^\r\n]+)/i.exec(stdout);
  if (named) return named[1].trim();
  const known = /[:：]\s*(FAT32|NTFS|exFAT)\s*$/im.exec(stdout);
  return known ? known[1] : undefined;
}

/** macOS `diskutil info <path>` 的文本输出 */
export function parseMacDiskutil(stdout: string): string | undefined {
  const personality = /File System Personality:\s*([^\r\n]+)/i.exec(stdout);
  if (personality) return personality[1].trim();
  const bundle = /Type \(Bundle\):\s*([^\r\n]+)/i.exec(stdout);
  if (bundle) return bundle[1].trim();
  const name = /Filesystem Type:\s*([^\r\n]+)/i.exec(stdout);
  return name ? name[1].trim() : undefined;
}

/**
 * macOS/Linux `mount` 兜底：找到覆盖目标目录的最长挂载点。
 * 例：`/dev/disk3s1 on /Volumes/USB (msdos, local, nodev)` → `msdos`
 */
export function parseMountFsType(stdout: string, dir: string): string | undefined {
  let best: { mount: string; fs: string } | null = null;
  for (const line of stdout.split('\n')) {
    const match = / on (.+?) \(([^,)]+)/.exec(line);
    if (!match) continue;
    const mount = match[1].replace(/\\040/g, ' ');
    const fs = match[2].trim();
    const covers = dir === mount || dir.startsWith(mount.endsWith('/') ? mount : `${mount}/`);
    if (!covers) continue;
    if (!best || mount.length > best.mount.length) best = { mount, fs };
  }
  return best?.fs;
}

/** 是否网络/远程文件系统（导出只做提示，不阻止） */
export function isNetworkFs(fsType?: string): boolean {
  if (!fsType) return false;
  return /smb|cifs|nfs|afp|webdav|fuse|sshfs|9p|unc/i.test(fsType);
}
