import { access, copyFile, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { projectDurationMs } from '../../shared/project';
import type { ProjectFile } from '../../shared/types';
import type { ProjectSummary, SaveProjectResult } from '../../shared/ipc';

/**
 * 项目文件存储（DATA-02）
 *
 * 口径：
 * - 单 JSON `.qjproj`（UTF-8 + schemaVersion），放在用户数据目录 projects/ 下。
 * - 关键操作后自动保存；覆盖写入前把旧文件复制为 `.qjproj.bak`（只保留 1 个备份）。
 * - 写入使用“临时文件 + rename”，避免崩溃留下半个文件。
 * - 删除项目需渲染层二次确认；本文件只负责文件操作。
 */

export function projectsDir(): string {
  return join(app.getPath('userData'), 'projects');
}

function projectFile(id: string): string {
  return join(projectsDir(), `${id}.qjproj`);
}

function backupFile(id: string): string {
  return `${projectFile(id)}.bak`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** 读取并解析项目文件；失败返回 null（由调用方决定是否回退备份） */
async function readProjectFile(path: string): Promise<ProjectFile | null> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as ProjectFile;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 保存项目：先备份旧版本，再写临时文件并原子替换 */
export async function saveProject(project: ProjectFile): Promise<SaveProjectResult> {
  await mkdir(projectsDir(), { recursive: true });
  const target = projectFile(project.id);
  const backupCreated = await exists(target);

  if (backupCreated) {
    // 只保留最近一次备份，直接覆盖
    await copyFile(target, backupFile(project.id));
  }

  const temp = `${target}.tmp`;
  await writeFile(temp, `${JSON.stringify(project, null, 2)}\n`, 'utf8');
  await rename(temp, target);

  return { savedAt: project.updatedAt, backupCreated };
}

/** 读取项目；useBackup=true 或主文件损坏时回退到 `1 个备份` */
export async function loadProject(
  id: string,
  useBackup = false,
): Promise<{ project: ProjectFile; restoredFromBackup: boolean } | null> {
  if (!useBackup) {
    const primary = await readProjectFile(projectFile(id));
    if (primary) return { project: primary, restoredFromBackup: false };
  }

  const backup = await readProjectFile(backupFile(id));
  if (backup) return { project: backup, restoredFromBackup: true };
  return null;
}

/** 首页项目列表：只读解析每个文件的项目名、时长与片段数 */
export async function listProjects(): Promise<ProjectSummary[]> {
  try {
    await mkdir(projectsDir(), { recursive: true });
    const entries = await readdir(projectsDir());
    const summaries: ProjectSummary[] = [];

    for (const name of entries) {
      if (!name.endsWith('.qjproj')) continue;
      const project = await readProjectFile(join(projectsDir(), name));
      if (!project) continue;
      summaries.push({
        id: project.id,
        name: project.name,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        durationMs: projectDurationMs(project),
        videoClipCount: project.videoClips.length,
        audioClipCount: project.audioClips.length,
        hasBackup: await exists(backupFile(project.id)),
      });
    }

    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    return [];
  }
}

/** 删除项目文件与备份（渲染层已二次确认）；不删除原始素材 */
export async function deleteProject(id: string): Promise<void> {
  for (const path of [projectFile(id), backupFile(id), `${projectFile(id)}.tmp`]) {
    try {
      await unlink(path);
    } catch {
      // 文件不存在时忽略
    }
  }
}
