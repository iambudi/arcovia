---
title: Findings
description: The architecture signals Arcovia evaluates.
---

Arcovia looks for signals that make a React or Next.js codebase harder to understand, change, and scale.

## Architecture and dependencies

- Circular runtime module dependencies
- Orphan modules
- Deep dependency chains
- High fan-in and fan-out modules
- God modules

Explicit `import type` and `export type` declarations stay in the dependency graph. They do not close runtime cycles or trigger the critical cycle penalty.

Deep-chain findings show the longest structural path, which can include type-only dependencies. Braces group mutually reachable modules that count as one step. The god-module rule skips files that only forward exports.

## Imports and exports

- Duplicate imports
- Unused internal exports
- Boundary violations from configured architecture policies

Duplicate-import findings count type-only and value declarations separately.

## Components and complexity

- Large components
- Deeply nested JSX
- Complexity and maintainability signals

## Framework awareness

Framework-aware behavior avoids common Next.js false positives. Route handler methods such as `GET` and `POST`, route-page exports, and metadata exports including `generateMetadata`, `generateStaticParams`, and `revalidate` are handled as framework conventions.

Each reported finding includes its location, evidence, severity, and a recommendation. Use the report’s filters to focus on the category or severity that matters to the current improvement effort.
