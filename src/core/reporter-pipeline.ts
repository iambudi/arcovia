import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { AnalysisReport } from "../domain/index.js";
import {
  type AnalysisBenchmarkProfile,
  type AnalysisJsonHistoryPoint,
  type ConsoleReporter,
  createAnalysisJson,
  type HtmlReporter,
  type JsonReporter,
} from "../reporters/index.js";
import {
  archiveName,
  hasErrorCode,
  publishReports,
  type ReportFilename,
  type ReportReplacement,
  recoverPublication,
  removeReportStaging,
  statIfPresent,
} from "./report-publication.js";

/** Requested outputs for one completed analysis. */
export interface ReporterOptions {
  readonly benchmark?: AnalysisBenchmarkProfile;
  readonly cliVersion?: string;
  readonly console?: boolean;
  readonly html?: boolean;
  readonly json?: boolean;
  readonly outputDirectory?: string;
}

/** Explicit output streams keep presentation I/O outside the Core Engine. */
export interface ReporterOutput {
  writeError(message: string): void;
  writeOutput(message: string): void;
}

/** Reporters and destination are injected so this pipeline remains independently testable. */
export interface ReporterPipelineDependencies {
  readonly consoleReporter: Pick<ConsoleReporter, "render">;
  readonly htmlReporter: Pick<HtmlReporter, "write">;
  readonly jsonReporter: Pick<JsonReporter, "write">;
  readonly now?: () => Date;
  readonly output: ReporterOutput;
}

/** Executes independently selectable report renderers after analysis has completed. */
export class ReporterPipeline {
  public constructor(private readonly dependencies: ReporterPipelineDependencies) {}

  public async execute(report: AnalysisReport, options: ReporterOptions = {}): Promise<void> {
    const directory = resolve(options.outputDirectory ?? ".");
    const htmlPath = join(directory, "report.html");
    const outputFiles: ReportFilename[] = [];
    if (options.json) outputFiles.push("analysis.json");
    if (options.html) outputFiles.push("report.html");
    if (outputFiles.length > 0) await this.writeReports(directory, outputFiles, report, options);
    if (options.console ?? true) {
      const consoleOutput = this.dependencies.consoleReporter.render(report, {
        cliVersion: options.cliVersion ?? report.version,
        outputFiles,
      });
      this.dependencies.output.writeOutput(consoleOutput.stdout);
      if (consoleOutput.stderr) this.dependencies.output.writeError(consoleOutput.stderr);
    }
    if (options.html && (options.console ?? true)) {
      this.dependencies.output.writeOutput(`Open HTML report: ${pathToFileURL(htmlPath).href}\n`);
    }
  }

  private async writeReports(
    directory: string,
    filenames: readonly ReportFilename[],
    report: AnalysisReport,
    options: ReporterOptions,
  ): Promise<void> {
    const staging = await claimReportOutput(directory);
    try {
      const historyDirectory = join(directory, "history");
      const timestamp = formatArchiveTimestamp(this.dependencies.now?.() ?? new Date());
      const suffix = await findArchiveSuffix(historyDirectory, timestamp);
      const reports = await Promise.all(
        filenames.map(async (filename) => {
          const latestPath = join(directory, filename);
          const previous = await statIfPresent(latestPath);
          if (previous !== undefined && !previous.isFile()) {
            throw new Error(`Expected a report file at ${latestPath}.`);
          }
          return { filename, latestPath, exists: previous !== undefined };
        }),
      );
      const previousJson = reports.find(
        (entry) => entry.exists && entry.filename === "analysis.json",
      );
      const previousHtml = reports.find(
        (entry) => entry.exists && entry.filename === "report.html",
      );
      const previous =
        previousJson === undefined
          ? undefined
          : await readHistoryPoint(previousJson.latestPath, undefined);
      const htmlGeneratedAt =
        previous === undefined || previousHtml === undefined
          ? undefined
          : await readHtmlGeneratedAt(previousHtml.latestPath);
      // A selective run can leave the latest HTML and JSON from different analyses.
      // Give them distinct archive names so history never pairs those two files.
      const htmlSuffix =
        htmlGeneratedAt !== undefined && htmlGeneratedAt !== previous?.generatedAt
          ? await findArchiveSuffix(historyDirectory, timestamp, suffix)
          : suffix;
      const replacements = reports.map(
        ({ filename, exists }): ReportReplacement => ({
          filename,
          ...(exists ? { archiveSuffix: filename === "report.html" ? htmlSuffix : suffix } : {}),
        }),
      );
      const history = await readArchiveHistory(directory);
      if (previous !== undefined) {
        history.push({
          ...previous,
          ...(previousHtml !== undefined && htmlSuffix === suffix
            ? { reportPath: `history/${archiveName("report.html", suffix)}` }
            : {}),
        });
      }
      const reportOptions = {
        ...(options.benchmark === undefined ? {} : { benchmark: options.benchmark }),
        cliVersion: options.cliVersion ?? report.version,
        engineVersion: report.version,
        history: history
          .sort((left, right) => left.generatedAt.localeCompare(right.generatedAt))
          .slice(-7),
        nodeVersion: report.metadata.nodeVersion,
      };
      const jsonOptions = { ...reportOptions, os: "unknown", platform: "unknown" };
      const artifact =
        options.json && options.html ? createAnalysisJson(report, jsonOptions) : undefined;
      if (options.json) {
        await this.dependencies.jsonReporter.write(
          join(staging, "analysis.json"),
          report,
          jsonOptions,
          artifact,
        );
      }
      if (options.html) {
        await this.dependencies.htmlReporter.write(
          join(staging, "report.html"),
          report,
          reportOptions,
          artifact,
        );
      }
      await publishReports(directory, staging, replacements);
    } finally {
      await removeReportStaging(directory, staging);
    }
  }
}

async function claimReportOutput(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const legacyStaging = join(directory, ".arcovia-pending");
  if ((await statIfPresent(legacyStaging)) !== undefined) {
    throw new Error(
      `Cannot verify the owner of ${legacyStaging}. Remove it only after confirming no writer is active.`,
    );
  }

  // Publish the PID with the claim itself, so a crash cannot leave an ownerless lock.
  const staging = await mkdtemp(join(directory, `.arcovia-pending-${process.pid}-`));
  try {
    // Register before listing claims. A writer that starts later sees this claim
    // before it can render or publish anything.
    const abandoned: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (!entry.isDirectory() || path === staging) continue;
      const owner = /^\.arcovia-pending-([1-9]\d*)-[a-z\d]{6}$/iu.exec(entry.name)?.[1];
      if (owner === undefined) continue;
      if (!isOwnerGone(Number(owner))) throw new Error(`Report output is busy at ${path}.`);
      abandoned.push(path);
    }
    for (const path of abandoned) {
      await recoverPublication(directory, path);
      await removeReportStaging(directory, path);
    }
    return staging;
  } catch (error) {
    await removeReportStaging(directory, staging);
    throw error;
  }
}

function isOwnerGone(pid: number): boolean {
  try {
    // Signal zero tests liveness without sending a signal to the owner.
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasErrorCode(error, "ESRCH");
  }
}

const ANALYSIS_ARCHIVE_NAME =
  /^analysis-((?:\d{4}|[+-]\d{6})-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-(\d+))?\.json$/u;
const MAX_ARCHIVE_READS = 32;
const ARCHIVE_READ_BATCH_SIZE = 4;

interface HistoryCandidate {
  readonly path: string;
  readonly reportPath: string | undefined;
  readonly sequence: number;
  readonly timestamp: number;
}

async function readArchiveHistory(directory: string): Promise<AnalysisJsonHistoryPoint[]> {
  const candidates = (
    await Promise.all([
      listHistoryCandidates(join(directory, "history"), "history/"),
      listHistoryCandidates(directory, ""),
    ])
  ).flat();
  // Use the archive name to bound disk I/O before reading embedded dates. The
  // wider window leaves room for invalid reports or changes in generation order.
  const recent = candidates
    .sort(
      (left, right) =>
        right.timestamp - left.timestamp ||
        right.sequence - left.sequence ||
        left.path.localeCompare(right.path),
    )
    .slice(0, MAX_ARCHIVE_READS);
  const history: AnalysisJsonHistoryPoint[] = [];
  for (let offset = 0; offset < recent.length; offset += ARCHIVE_READ_BATCH_SIZE) {
    const points = await Promise.all(
      recent
        .slice(offset, offset + ARCHIVE_READ_BATCH_SIZE)
        .map(({ path, reportPath }) => readHistoryPoint(path, reportPath)),
    );
    for (const point of points) if (point !== undefined) history.push(point);
  }
  // When generation dates tie, keep the newer archive in the visible window.
  return history.reverse();
}

async function listHistoryCandidates(
  directory: string,
  prefix: string,
): Promise<HistoryCandidate[]> {
  let entries: Set<string>;
  try {
    entries = new Set(await readdir(directory));
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return [];
    throw error;
  }
  return [...entries].flatMap((entry) => {
    const archive = ANALYSIS_ARCHIVE_NAME.exec(entry);
    if (archive === null && (prefix === "" || !/^analysis-.*\.json$/u.test(entry))) {
      return [];
    }
    const html = entry.replace(/^analysis-/u, "report-").replace(/\.json$/u, ".html");
    const timestamp =
      archive === null
        ? Number.NaN
        : Date.parse(`${archive[1]}T${archive[2]}:${archive[3]}:${archive[4]}.${archive[5]}Z`);
    return [
      {
        path: join(directory, entry),
        reportPath: entries.has(html) ? `${prefix}${html}` : undefined,
        sequence: Number(archive?.[6] ?? 1),
        timestamp: Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY,
      },
    ];
  });
}

async function readHistoryPoint(
  path: string,
  reportPath: string | undefined,
): Promise<AnalysisJsonHistoryPoint | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isHistoryArtifact(value)) return undefined;
    return {
      generatedAt: value.metadata.generatedAt,
      overallScore: value.summary.overallScore,
      ...(reportPath === undefined ? {} : { reportPath }),
    };
  } catch {
    return undefined;
  }
}

async function readHtmlGeneratedAt(path: string): Promise<string | undefined> {
  try {
    const html = await readFile(path, "utf8");
    const data = /<script>window\.__ARCOVIA_ANALYSIS__=(.*);<\/script>/u.exec(html)?.[1];
    const value: unknown = data === undefined ? undefined : JSON.parse(data);
    return isHistoryArtifact(value) ? value.metadata.generatedAt : undefined;
  } catch {
    return undefined;
  }
}

function isHistoryArtifact(value: unknown): value is {
  readonly metadata: { readonly generatedAt: string };
  readonly summary: { readonly overallScore: number };
} {
  if (
    typeof value !== "object" ||
    value === null ||
    !("metadata" in value) ||
    !("summary" in value)
  ) {
    return false;
  }
  const { metadata, summary } = value;
  return (
    typeof metadata === "object" &&
    metadata !== null &&
    "generatedAt" in metadata &&
    typeof metadata.generatedAt === "string" &&
    typeof summary === "object" &&
    summary !== null &&
    "overallScore" in summary &&
    typeof summary.overallScore === "number" &&
    summary.overallScore >= 0 &&
    summary.overallScore <= 100
  );
}

async function findArchiveSuffix(
  directory: string,
  timestamp: string,
  reserved?: string,
): Promise<string> {
  let suffix = timestamp;
  let sequence = 2;
  while (
    suffix === reserved ||
    (await statIfPresent(join(directory, archiveName("analysis.json", suffix)))) !== undefined ||
    (await statIfPresent(join(directory, archiveName("report.html", suffix)))) !== undefined
  ) {
    suffix = `${timestamp}-${sequence}`;
    sequence += 1;
  }
  return suffix;
}

function formatArchiveTimestamp(date: Date): string {
  return date.toISOString().replaceAll(":", "-").replace(".", "-");
}
