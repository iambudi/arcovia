---
title: Custom policy rules
description: Define and enforce project-specific module boundaries with .arcovia.json.
---

Custom policy rules let your team encode architectural boundaries in version control. Arcovia evaluates them against resolved local imports and reports violations alongside its built-in findings.

Available in Arcovia `v0.2.0` and later.

## Quick start

Create `.arcovia.json` in the project root:

```json
{
  "extends": ["arcovia:recommended"],
  "policies": [
    {
      "id": "no-server-imports",
      "description": "UI cannot import server modules",
      "from": ["src/components/**", "src/app/**"],
      "disallow": ["src/server/**"],
      "severity": "error",
      "recommendation": "Move server logic behind an API or shared abstraction."
    }
  ]
}
```

Run Arcovia normally:

```bash
npx arcovia analyze .
```

If a matching component imports a server module, Arcovia creates an `architecture-policy` finding at that import statement.

## Policy fields

| Field | Required | Purpose |
| --- | --- | --- |
| `id` | Yes | Unique, stable kebab-case identifier. |
| `description` | Yes | Explains the boundary to your team. |
| `from` | Yes | Project-relative source glob patterns. |
| `allow` | One mode | Only these local destinations may be imported. |
| `disallow` | One mode | These local destinations may not be imported. |
| `severity` | Yes | `info`, `warning`, or `error`. |
| `recommendation` | No | Remediation text shown with violations. |
| `enabled` | No | Boolean. Set to `false` to disable an inherited policy. |

Use exactly one of `allow` or `disallow`.

## Common patterns

### Layer boundaries

```json
{
  "id": "ui-to-server",
  "description": "UI modules must not access server modules directly",
  "from": ["src/ui/**"],
  "disallow": ["src/server/**"],
  "severity": "error"
}
```

### Feature boundaries

```json
{
  "id": "orders-users-boundary",
  "description": "Orders must not depend on Users implementation details",
  "from": ["src/features/orders/**"],
  "disallow": ["src/features/users/**"],
  "severity": "warning"
}
```

### Shared modules only

`allow` is a strict local-destination allowlist.

```json
{
  "id": "feature-shared-only",
  "description": "Features communicate through shared modules",
  "from": ["src/features/**"],
  "allow": ["src/shared/**"],
  "severity": "warning"
}
```

## Presets and overrides

`extends` adds a policy baseline. A project policy with the same `id` replaces that preset policy. A new ID is added alongside it. Each ID may appear only once in the project's `policies` array.

To disable an inherited policy:

```json
{
  "extends": ["arcovia:recommended"],
  "policies": [{ "id": "no-server-imports", "enabled": false }]
}
```

Without `.arcovia.json`, Arcovia runs its built-in rules but no policy preset. With a configuration file and no `extends`, only policies declared in that file are evaluated.

## Matching and reporting

Patterns match normalized, project-relative paths using forward slashes. Arcovia resolves local relative imports and supported aliases before evaluating a policy, so equivalent import spellings point to the same target.

In a workspace, Arcovia resolves aliases using the closest `tsconfig.json` or `jsconfig.json` to the importing file, up to the project root. If no configured mapping matches `@/`, the conventional alias looks under `src/` in the importing package. Policy patterns still use paths relative to the analyzed project root, such as `apps/web/src/server/**`.

Static imports and re-exports are evaluated. Each violating statement produces one finding at its starting position, even when it re-exports several symbols. External packages, unresolved imports, and dynamic imports are outside this policy contract.

Each violation contains the policy ID, source and resolved target paths, severity, and optional recommendation. Policy status is summarized in the CLI and HTML report.

## Invalid configuration

Arcovia stops before analysis if the configuration is invalid. Examples include malformed JSON, a `policies` value other than an array, an `enabled` value other than a boolean, duplicate IDs within the project's `policies` array, invalid severity values, empty pattern lists, and policies defining both `allow` and `disallow`.
