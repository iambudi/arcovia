import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

export type ReportFilename = "analysis.json" | "report.html";

export interface ReportReplacement {
  readonly filename: ReportFilename;
  readonly archiveSuffix?: string;
}

type PublicationEntry = { readonly filename: ReportFilename } & (
  | { readonly archiveSuffix?: never }
  | {
      readonly archiveSuffix: string;
      readonly archiveIdentity: string;
    }
);

const FILENAMES = ["analysis.json", "report.html"] as const;
const JOURNAL = "publication.json";
const ARCHIVE_SUFFIX = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-\d+)?$/u;

export function archiveName(filename: ReportFilename, suffix: string): string {
  return filename === "analysis.json" ? `analysis-${suffix}.json` : `report-${suffix}.html`;
}

export async function publishReports(
  directory: string,
  staging: string,
  replacements: readonly ReportReplacement[],
): Promise<void> {
  const history = join(directory, "history");
  const entries: PublicationEntry[] = [];
  for (const { filename, archiveSuffix } of replacements) {
    if (archiveSuffix === undefined) {
      entries.push({ filename });
      continue;
    }
    await mkdir(history, { recursive: true });
    await copyFile(join(directory, filename), backupPath(staging, filename));
    // The archive may live on another volume. Stage it beside its destination
    // so publishing it only requires a rename within that volume.
    const draftArchive = archiveDraftPath(directory, staging, filename);
    await copyFile(backupPath(staging, filename), draftArchive, constants.COPYFILE_EXCL);
    const archiveIdentity = fileIdentity(await lstat(draftArchive, { bigint: true }));
    entries.push({ filename, archiveIdentity, archiveSuffix });
  }

  // Make the rollback plan visible before any archive or latest report changes.
  const journal = join(staging, JOURNAL);
  const draft = `${journal}.tmp`;
  await writeFile(draft, JSON.stringify(entries));
  await rename(draft, journal);
  try {
    for (const { filename, archiveSuffix } of entries) {
      if (archiveSuffix !== undefined) {
        const archive = join(history, archiveName(filename, archiveSuffix));
        if ((await statIfPresent(archive)) !== undefined) {
          throw new Error(`Report archive already exists at ${archive}.`);
        }
        await rename(archiveDraftPath(directory, staging, filename), archive);
      }
    }
    for (const { filename } of entries) {
      await rename(join(staging, filename), join(directory, filename));
    }
    await rm(journal);
  } catch (error) {
    try {
      await recoverPublication(directory, staging);
    } catch (recoveryError) {
      throw new AggregateError(
        [error, recoveryError],
        `Could not restore reports. Recovery files remain in ${staging}.`,
      );
    }
    throw error;
  }
}

export async function recoverPublication(directory: string, staging: string): Promise<void> {
  const journal = join(staging, JOURNAL);
  let content: string;
  try {
    content = await readFile(journal, "utf8");
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return;
    throw error;
  }
  const replacements: unknown = JSON.parse(content);
  if (
    !Array.isArray(replacements) ||
    !replacements.every(isReplacement) ||
    new Set(replacements.map(({ filename }) => filename)).size !== replacements.length
  ) {
    throw new Error(`Invalid report publication journal at ${journal}.`);
  }
  for (const entry of replacements) {
    const { filename, archiveSuffix } = entry;
    const latest = join(directory, filename);
    const backup = backupPath(staging, filename);
    if ((await statIfPresent(join(staging, filename))) === undefined) {
      if (archiveSuffix === undefined) {
        await rm(latest, { force: true });
      } else {
        const restore = join(staging, `restore-${filename}`);
        await copyFile(backup, restore);
        await rename(restore, latest);
      }
    }
    if (
      archiveSuffix !== undefined &&
      (await statIfPresent(archiveDraftPath(directory, staging, filename))) === undefined
    ) {
      const archive = join(directory, "history", archiveName(filename, archiveSuffix));
      const archived = await statIfPresent(archive);
      if (archived !== undefined && fileIdentity(archived) === entry.archiveIdentity) {
        await rm(archive);
      }
    }
  }
  // Keep the backups until rollback finishes so another interruption can retry it.
  await rm(journal);
}

export async function removeReportStaging(directory: string, staging: string): Promise<void> {
  if ((await statIfPresent(join(staging, JOURNAL))) === undefined) {
    for (const filename of FILENAMES) {
      await rm(archiveDraftPath(directory, staging, filename), { force: true });
    }
    await rm(staging, { force: true, recursive: true });
  }
}

function isReplacement(value: unknown): value is PublicationEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    "filename" in value &&
    (value.filename === "analysis.json" || value.filename === "report.html") &&
    (!("archiveSuffix" in value) ||
      (typeof value.archiveSuffix === "string" &&
        ARCHIVE_SUFFIX.test(value.archiveSuffix) &&
        "archiveIdentity" in value &&
        typeof value.archiveIdentity === "string"))
  );
}

function fileIdentity(stats: { readonly dev: bigint; readonly ino: bigint }): string {
  return `${stats.dev}:${stats.ino}`;
}

function archiveDraftPath(directory: string, staging: string, filename: ReportFilename): string {
  return join(directory, "history", `${basename(staging)}-${filename}.tmp`);
}

function backupPath(staging: string, filename: ReportFilename): string {
  return join(staging, `previous-${filename}`);
}

export async function statIfPresent(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

export function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
