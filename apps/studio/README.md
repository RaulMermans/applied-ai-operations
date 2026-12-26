# @aao/studio

Optional compiled Studio frontend. The package contains pre-built static assets only. React is bundled at build time and is not a runtime dependency of an installed copy.

Install it next to `@aao/control-plane`. The Framework SDK does not include this package.

```sh
# after packing
npm install ./aao-studio-1.0.0-rc.1.tgz ./aao-control-plane-1.0.0-rc.1.tgz
npx aao studio --project .
```
