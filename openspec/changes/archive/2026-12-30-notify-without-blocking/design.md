## Decisions

Keep the personal mode outside detector settings so a failed scan can still
notify. Map outcomes at the operation boundary after classification. Keep
the review store out of advisory Git checks. Bound BB background work and
retain only safe, thread-scoped status. Separate display decisions from
permissions to read masked context or propose edits.

## Risks

Hook execution still takes time. Missing binaries and host-level timeouts
remain outside Guard's control. Background work can be lost on shutdown.
