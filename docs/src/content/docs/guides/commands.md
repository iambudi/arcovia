---
title: Commands
description: CLI commands and common analysis options.
---

## Analyze a project

```bash
arcovia analyze .
```

`analyse` is available as a British-English alias.

## Analyze another directory

```bash
arcovia analyze ../my-next-app
```

## Control generated artifacts

```bash
# Choose where reports are written
arcovia analyze . --output ./reports

# Generate only the HTML report
arcovia analyze . --html

# Generate only the JSON analysis artifact
arcovia analyze . --json

# Generate the HTML report and open it
arcovia analyze . --open
```

Use a separate output directory for each project. Arcovia checks the latest JSON and HTML reports for a different project ID before writing either format. Project IDs depend on the project root path, so use a fresh output directory after moving the project or changing its checkout path. Reports with an unknown project ID can still be archived, but their scores are excluded from the timeline.

## Check your environment

```bash
arcovia doctor
arcovia doctor ../my-next-app
```

Use `doctor` to see the Arcovia and Node.js versions, the project root Arcovia finds, and the framework it detects from the root `package.json`. It exits with an error if it cannot find the project root or parse the manifest.

To see analysis progress diagnostics on stderr, run `arcovia analyze . --verbose`.

## Use custom policy rules

Arcovia `v0.2.0` automatically reads `.arcovia.json` from the analyzed project root.

```bash
arcovia analyze .
```

Use this file to define custom architecture boundaries, extend `arcovia:recommended`, or tune policy scoring. See [custom policy rules](../custom-policy-rules/) for the supported schema.

## Benchmark context

```bash
# Use Arcovia's built-in quality-band baseline
arcovia analyze . --benchmark

# Supply a versioned benchmark profile
arcovia analyze . --benchmark ./arcovia-benchmark.json
```

Benchmark data gives context for a score; it does not change the underlying static-analysis findings.
