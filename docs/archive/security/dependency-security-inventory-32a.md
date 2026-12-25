# Sprint 32A workspace advisory inventory

Snapshot: 2026-12-03, Node 22.23.4, pnpm 10.26.0. Source: fresh `pnpm audit --json` after the AI SDK 6.0.220 update and Zod migration rollback. This inventory covers the entire development workspace and is **not** the installed SDK runtime security verdict. Package-level records: {"info":0,"low":7,"moderate":30,"high":8,"critical":3}. Unique advisory/package pairs: 42. Raw audit data was captured locally at `/tmp/aao-32a-current-workspace-audit.json`.

| Advisory | Package | Severity | Affected versions | Patched versions |
| --- | --- | --- | --- | --- |
| GHSA-27r3-jxmh-p828 | body-parser | high | >=2.0.0 <2.4.0 | >=2.4.0 |
| GHSA-2m5v-pch6-74hx | undici | high | >=7.0.0 <7.30.1 | >=7.30.1 |
| GHSA-333x-w4r6-6crp | fast-uri | low | >=4.0.0 <4.2.3 | >=4.2.3 |
| GHSA-389g-gv7q-r4x8 | fastify | low | >=5.12.2 <5.12.6 | >=5.12.6 |
| GHSA-3g3m-2fjr-6pw4 | glob | moderate | >=9.0.0 <13.0.7 | >=13.0.7 |
| GHSA-3gg2-335m-rxc6 | hono | low | >=3.12.0 <=4.13.15 | >=4.13.16 |
| GHSA-46wx-v44x-9hh2 | hono | moderate | <4.13.16 | >=4.13.16 |
| GHSA-4h7h-rv7c-7m2v | hono | moderate | >=4.5.1 <=4.13.15 | >=4.13.16 |
| GHSA-4m76-xfj5-7975 | hono | moderate | <4.13.16 | >=4.13.16 |
| GHSA-4qv8-2p9j-2685 | undici | moderate | >=7.0.0 <7.30.1 | >=7.30.1 |
| GHSA-4w7w-5xrc-9h26 | undici | high | >=7.0.0 <7.30.1 | >=7.30.1 |
| GHSA-55wc-3pg8-jfw6 | undici | moderate | >=7.15.0 <7.30.1 | >=7.30.1 |
| GHSA-587h-7wmj-h5pm | vite | high | >=7.0.0 <=7.3.6 | >=7.3.7 |
| GHSA-5gmw-xhrv-c9v3 | tinypool | critical | <=2.1.0 | >=2.1.1 |
| GHSA-5r4p-p66f-jhc7 | hono | moderate | >=4.12.4 <4.13.11 | >=4.13.11 |
| GHSA-68fv-2mgg-jv7q | source-map-js | high | >=1.0.0 <1.2.2 | >=1.2.2 |
| GHSA-698v-4r3x-3vcv | vite | moderate | >=7.0.0 <=7.3.6 | >=7.3.7 |
| GHSA-6pq8-jhm2-2vcw | qs | moderate | >=6.7.0 <=6.16.0 | >=6.16.1 |
| GHSA-82fw-gwwq-j7x9 | @vitest/mocker | moderate | >=2.1.0 <4.1.11 | >=4.1.11 |
| GHSA-82fw-gwwq-j7x9 | vitest | moderate | >=2.1.0 <4.1.11 | >=4.1.11 |
| GHSA-85c8-ppgw-ccpr | tinypool | critical | <2.1.2 | >=2.1.2 |
| GHSA-9fm3-97px-rjf6 | undici | moderate | >=7.0.0 <7.30.1 | >=7.30.1 |
| GHSA-9jrq-w75r-8gcw | vite | low | >=7.0.0 <=7.3.6 | >=7.3.7 |
| GHSA-c859-jr93-m5j4 | minimatch | moderate | >=7.4.0 <=11.0.7 | >=11.0.8 |
| GHSA-f72v-6w45-q472 | undici | moderate | >=7.15.0 <7.30.1 | >=7.30.1 |
| GHSA-g3hv-75wg-m249 | minimatch | moderate | >=7.0.0 <11.0.1 | >=11.0.1 |
| GHSA-ghv9-86vm-4v8m | cross-spawn | critical | >=7.0.0 <7.1.0 | >=7.1.0 |
| GHSA-h7mg-cq63-vhpq | hono | moderate | >=4.1.4 <=4.13.15 | >=4.13.16 |
| GHSA-jpvv-r467-5p4w | @hono/node-server | moderate | >=2.0.0 <2.1.6 | >=2.1.6 |
| GHSA-mrhx-c7xc-m3w5 | zod | high | <4.6.6 | >=4.6.6 |
| GHSA-qrxm-fqhp-jwvm | undici | high | >=7.0.0 <7.30.1 | >=7.30.1 |
| GHSA-qv5m-9pm6-hqp3 | @hono/node-server | moderate | >=2.0.0 <2.1.6 | >=2.1.6 |
| GHSA-qxg6-89mg-rqv8 | @vitest/mocker | moderate | >=2.1.0-beta.7 <4.1.12 | >=4.1.12 |
| GHSA-r825-w8mm-5pxw | vite | moderate | >=7.0.0 <=7.3.6 | >=7.3.7 |
| GHSA-rmxm-3fg6-px4f | @hono/node-server | moderate | >=1.19.10 <2.1.3 | >=2.1.3 |
| GHSA-rq7h-c2jc-7f22 | vite | moderate | >=7.0.0 <=7.3.6 | >=7.3.7 |
| GHSA-rxp7-6hxx-x8q5 | ip-address | moderate | <=10.7.3 | >=10.7.4 |
| GHSA-w5hq-g745-h8pq | uuid | moderate | <11.1.1 | >=11.1.1 |
| GHSA-w74x-v6f9-j3xg | fast-uri | moderate | >=4.0.0 <4.2.3 | >=4.2.3 |
| GHSA-wjr9-j795-jxcr | fast-uri | moderate | >=4.0.1 <4.2.3 | >=4.2.3 |
| GHSA-xhq7-xmqj-769h | fast-uri | low | >=4.0.0 <4.2.3 | >=4.2.3 |
| GHSA-xjj6-f33q-929c | undici | high | >=7.18.0 <7.30.1 | >=7.30.1 |

Reachability and remediation decisions for the three sprint-targeted advisories are in [the Sprint 32A record](../sprints/sprint-32a-completion.md). The installed npm and pnpm runtime audit reports are produced by `pnpm release:verify:security` under ignored `docs/release/out/sdk-security/`; their results must be assessed separately.
