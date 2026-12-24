/**
 * Environment for a child process that must not inherit the repository's configuration.
 * Only named variables cross over. NODE_EXTRA_CA_CERTS is one of them, and only when the parent has it:
 * behind a TLS-inspecting proxy, npm otherwise retries SELF_SIGNED_CERT_IN_CHAIN until the step times out.
 * It adds trust anchors; certificate verification is never relaxed.
 */
export function isolatedEnv(overrides = {}, parent = process.env) {
  return {
    PATH: parent.PATH,
    HOME: parent.HOME,
    TMPDIR: parent.TMPDIR ?? "/tmp",
    ...(parent.NODE_EXTRA_CA_CERTS ? { NODE_EXTRA_CA_CERTS: parent.NODE_EXTRA_CA_CERTS } : {}),
    ...overrides,
  };
}
