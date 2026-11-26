import { resolve } from "node:path";
import type { Command } from "commander";

import {
  InvalidPackageJsonError,
  ProjectNotFoundError,
  ProjectScanner,
} from "../../scanner/index.js";
import type { CliDependencies } from "../dependencies.js";
import { CliError, ExitCode } from "../errors/index.js";

/** Registers the doctor command. */
export function register(program: Command, dependencies: CliDependencies): void {
  program
    .command("doctor [project-path]")
    .description("Check project discovery and framework detection")
    .action(async (projectPath?: string) => {
      const path = resolve(dependencies.currentDirectory(), projectPath ?? ".");
      try {
        const project = await new ProjectScanner().inspect(path);
        dependencies.standardOutput.write(
          `Arcovia v${dependencies.version} on Node.js ${process.version}\nProject root: ${project.root}\nDetected framework: ${project.framework}\n`,
        );
      } catch (error) {
        if (error instanceof ProjectNotFoundError) {
          throw new CliError(
            error.message,
            ExitCode.ProjectNotFound,
            error.suggestions,
            error.errorCode,
          );
        }
        if (error instanceof InvalidPackageJsonError) {
          throw new CliError(
            error.message,
            ExitCode.ConfigurationError,
            error.suggestions,
            error.errorCode,
          );
        }
        throw error;
      }
    });
}
