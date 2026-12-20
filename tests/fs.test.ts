import { describe, expect, it } from 'vitest';
import {
  isNetworkFs,
  parseDfFilesystemType,
  parseFsutilFileSystem,
  parseMacDiskutil,
  parseMountFsType,
  parseWindowsLogicalDisk,
  windowsDriveRoot,
} from '../shared/fs';

/** 跨平台文件系统解析（EXP-02：FAT32 / 跨卷兜底） */
describe('跨平台文件系统解析', () => {
  it('Windows 盘符根与 UNC', () => {
    expect(windowsDriveRoot('C:\\Users\\a\\video.mp4')).toBe('C:\\');
    expect(windowsDriveRoot('d:/media/out.mp4')).toBe('D:\\');
    expect(windowsDriveRoot('\\\\server\\share\\out.mp4')).toBeUndefined();
  });

  it('解析 df -T -P 输出', () => {
    const stdout = `Filesystem     Type 1024-blocks Used Available Capacity Mounted on
/dev/sda1      ext4   1000000 1000 999000 1% /
tmpfs          tmpfs   100000   0 100000 0% /tmp`;
    expect(parseDfFilesystemType(stdout)).toBe('tmpfs');
  });

  it('解析 PowerShell 逻辑磁盘 JSON（单对象与数组）', () => {
    expect(parseWindowsLogicalDisk('{"FileSystem":"FAT32","DriveType":2}')).toEqual({
      fileSystem: 'FAT32',
      driveType: 2,
    });
    expect(parseWindowsLogicalDisk('[{"FileSystem":"NTFS","DriveType":3}]')?.fileSystem).toBe('NTFS');
    expect(parseWindowsLogicalDisk('not-json')).toBeUndefined();
  });

  it('解析 fsutil 中英文输出', () => {
    expect(parseFsutilFileSystem('File System Name : FAT32')).toBe('FAT32');
    expect(parseFsutilFileSystem('文件系统名 : exFAT')).toBe('exFAT');
    expect(parseFsutilFileSystem('File System Name : NTFS\n...')).toBe('NTFS');
    expect(parseFsutilFileSystem('unknown')).toBeUndefined();
  });

  it('解析 diskutil 输出', () => {
    const stdout = `   Device Identifier:        disk2s1
   File System Personality:   MS-DOS FAT32
   Type (Bundle):             msdos`;
    expect(parseMacDiskutil(stdout)).toBe('MS-DOS FAT32');
    expect(parseMacDiskutil('   Type (Bundle):             apfs')).toBe('apfs');
    expect(parseMacDiskutil('nothing')).toBeUndefined();
  });

  it('mount 兜底选择最长挂载点并还原空格', () => {
    const stdout = `/dev/disk3s1 on / (apfs, local, journaled)
/dev/disk4s1 on /Volumes/My\\040Disk (msdos, local, nodev)
/dev/disk5s1 on /mnt/other (ext4, local)
map -hosts on /net (autofs, nosuid, automounted)`;
    expect(parseMountFsType(stdout, '/Volumes/My Disk/out.mp4')).toBe('msdos');
    expect(parseMountFsType(stdout, '/Users/a/out.mp4')).toBe('apfs');
    expect(parseMountFsType(stdout, '/mnt/other/out.mp4')).toBe('ext4');
    expect(parseMountFsType(stdout, '/mnt/other2/out.mp4')).toBe('apfs');
  });

  it('网络文件系统识别', () => {
    expect(isNetworkFs('smbfs')).toBe(true);
    expect(isNetworkFs('cifs')).toBe(true);
    expect(isNetworkFs('nfs4')).toBe(true);
    expect(isNetworkFs('NTFS')).toBe(false);
    expect(isNetworkFs(undefined)).toBe(false);
  });
});
