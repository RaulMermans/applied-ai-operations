# ADR-055: A store version that fails closed

Status: accepted (Sprint 47). Amends [ADR-019](ADR-019-durable-execution-checkpoints-and-replay.md), [ADR-042](ADR-042-governed-external-execution.md), and [ADR-051](ADR-051-durable-multi-worker-runtime.md).

## Context

Until now, an old and a new AAO could use one store at the same time. The Postgres migrations had numbers and checksums, but a process compared them only when it started. A worker that was already running went on after an upgrade. A file store had no version at all. The rule "stop everything first" was written down, and nothing checked it.

## Decision

**One integer, `STORE_VERSION`, starts at 1.** It covers the layout and the meaning of everything AAO keeps. Raise it whenever a process of the previous version must not write any more, also when no table changes. It is separate from the package version and from the numbers of the migrations. A process and its store must have the same number. No setting turns this off.

**In Postgres, the database decides.** Migration 3 stores the number in `aao.store_meta`. Every connection of AAO declares its own number, and a trigger on every table that a runtime can write compares the two. That also stops a process that runs during an upgrade, and one from Sprint 46 or earlier, which declares nothing. A worker or hosted control plane that is refused this way ends with exit code 1. The check at the start stays, because it can say what to do.

**In a file store, a marker and the lock decide.** The first write puts the number into `store.json`. It is read when the store opens and again before every write. The writer lock got a second format, which older versions cannot read, so they refuse to write. For that reason the lock is no longer removed: it stays, marked as released.

**A store without a version is not guessed.** An empty file store gets the number. One with records needs `aao store upgrade`, and a database needs `aao-postgres migrate`.

**An upgrade needs a store that nobody works on.** `migrate` locks all tables, which waits for writes on their way, and refuses if a job is queued or running. Unfinished Runs stop it too, unless the operator accepts them with `--allow-waiting`. A rejected Run does not count: it still waits for someone to close it, but it can only fail. The file upgrade has the same rules for Runs, and needs the writer lock.

**Local Studio ends as well.** It used to start with its controls switched off, or to show no Runs. Neither told the operator what was wrong.

## Consequences

- Every existing file store needs `aao store upgrade` once.
- An older version can still **read** an upgraded file store. Only its writes are refused.
- An older Studio that runs during the upgrade of a file store lets go of its lock between two decisions, so the upgrade cannot see it. Its next write is refused.
- Trace and Audit files beside a file store have no marker of their own. A host opens the durable store first, and stops there.
- Someone who changes rows by hand must set `aao.store_version` in their session first.
- A new table needs the trigger. A test fails if it is missing.
- A migration that raises the number updates `aao.store_meta` first, so its own changes to the data are allowed.
- There is no downgrade. Restore the backup.

## Alternatives considered

- **Only check at the start:** leaves the old worker running, which is the dangerous case.
- **Check when a job is claimed:** an old version does not have that code, and a job can be running at that moment.
- **Migrate at the start by itself:** two versions can start at the same time, and the runtime role must not change tables.
- **Move the file store to a new folder:** an old version would find an empty store and start again from nothing.
