# Note: Bringing productivity tools into the factory workflow

Status: implemented

## Problem

Retrospectives yield reusable lessons. Some belong in documentation. Others work best as skills or MCP services. Installing these artifacts directly in the current environment could let the worker proposing an improvement change the rules for accepting future work.

## Decision

This repository maintains skills in source control. Verify changes with offline examples before submitting them for independent review. Merging source changes grants no permission to activate them, access the network, use credentials or publish. Documentation maintainers share [factory-docs](../../../../skills/factory-docs/SKILL.md) to avoid maintaining the same facts in multiple places. The [documentation decision](2026-12-27-docs-learning.en.md) covers ownership, decision records and translation direction.

In the baseline before the refactor, the coordinator screened retrospective recommendations and chose a deliverable type. The factory then applied [checks for that type](https://github.com/zlink-cloudtech/software-factory/blob/223a44ba2d5940697844ca72edc350cfc70d3e0b/src/productivity.mjs). The current npm package ships one [DSH Web preset](../../../../docs/architecture.en.md#components) and excludes repository maintenance skills.

## Alternatives

A separate productivity team would duplicate scheduling, retry, and merge logic. Keyword routing could misinterpret a request for an MCP example in a README as a request to build a service. Keeping lessons solely in retrospective reports would leave their usefulness in other contexts untested.

## Impact and verification

Run `npm run build` to [verify the package contents](../../../../scripts/verify-package.mjs) and preset. Run `node --test test/gates.test.mjs` to confirm that repairs require fresh checks and another independent review. Structural checks cannot establish service semantics or how often skills trigger. Project tests and independent review remain necessary.
