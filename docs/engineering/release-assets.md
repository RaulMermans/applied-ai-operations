# Release asset policy

Git history is permanent, so every binary committed here is paid for by every clone.

- **Sprint evidence images stay out of Git from Sprint 40 on.** Attach screenshots and recordings to the GitHub release, pull request or CI artifact, and link them from the completion record.
- **Allowed in Git:** images a tracked document or the product itself renders, such as the README logo and Studio icons. Export at no more than three times the displayed size, strip metadata, and keep each under 200 KB.
- **Generated outputs** (tarballs, qualification JSON, `docs/release/out/`) are ignored and must not be committed. Records quote the commit SHA and hashes instead.
- **Existing images** in `docs/release/studio-36` to `studio-39` stay: published records and the README link to them, and removing them would not shrink history. History is not rewritten.
