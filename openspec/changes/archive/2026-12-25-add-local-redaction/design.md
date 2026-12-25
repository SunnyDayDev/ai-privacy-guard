## Context

The agent inspection path discards some personal data and applies exceptions
before reaching a Decision. A caller requesting redaction needs the original
ranges, including values that would be allowed through an inspection gate.

## Goals / Non-Goals

Return local, deterministic text for a given set of findings. Keep the CLI
usable without BB or a worker. Do not retain a lookup table or change hook
decisions.

## Decisions

1. Request one Worker API scan with the mask profile. The existing context
   inference path supports both bundled adapters. The worker keeps all
   predicted categories and adds shared rule findings. Separate calls to
   multiple adapters would increase latency and change coverage.
2. Translate native labels in the adapter. The CLI embeds
   `engine/categories.json` and Python loads the same file. Its order
   determines the label of an overlapping group independently of which
   detector reported a match first.
3. Validate the entire reply and render once from original UTF-8 byte
   offsets. Replacing values in a worker-provided string would invalidate
   the built-in ranges. Direct worker redaction uses the same ordering
   with only the findings available to the worker.

## Risks / Trade-offs

Missed values can pass through. Broad ranges can hide surrounding syntax.
A generic secret may remain unclassified. Review the output before sharing
and check the exit code before consuming it.

## Migration Plan

Deploy the matching CLI, client and worker, then restart a running daemon.
Package the vocabulary with the Python modules. Older workers may reject
the new profile. Treat rejection as incomplete inspection. Existing clients
can keep using their previous profiles.
