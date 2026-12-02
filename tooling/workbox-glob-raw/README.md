# Workbox glob entry adapter

Workbox's build-time `glob` dependency is routed through this package. It forwards
the upstream CommonJS, ESM and type exports from the supported `glob/raw` entry.
No matching logic is copied or patched here.

Glob's default minified entry embeds its dependencies. Selecting the raw entry
makes it use the separately installed, locked matcher instead. The root package
scopes this adapter to Workbox 7.4.1 and pins that matcher's fixed version. The
application's runtime dependencies and Workbox configuration are unchanged.

`tests/toolchain-pwa.test.mjs` checks the actual module resolution, both entry
formats, literal escaping and Workbox manifest generation. Remove the adapter
when an upstream Workbox/Glob release uses the required fixed matcher directly;
verify the produced precache manifest and service-worker assets when doing so.

Upstream references:

- https://github.com/isaacs/node-glob#performance
- https://github.com/isaacs/node-glob/blob/v14.0.7/package.json
- https://github.com/isaacs/minimatch/security/advisories/GHSA-c859-jr93-m5j4
