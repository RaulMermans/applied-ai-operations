/** Shared by the producer and the control-plane reader, so both refuse the same names. */
export const HOSTILE_ARTIFACT_NAMES = [
  "../brief.md", "..\\brief.md", "/etc/passwd", "a/brief.md", "%2e%2e%2fbrief.md", "brief.md\u0000", "BRIEF.md", " brief.md", "", ".",
  "constructor", "toString", "notes.txt", "run.other/brief.md", "x".repeat(300),
];
