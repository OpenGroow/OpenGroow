# @opengroow/groowhub-cli

The tooling of the OpenGroow hub repository (groowhub). It checks and builds what the hub distributes with the code the product runs at installation, so the hub validates and releases its packages in CI without a checkout of the product.

```bash
# Templates
npx @opengroow/groowhub-cli@0.17.0 validate template packages/video [--tag video@1.0.0]

# What any package archive holds, as JSON (Agent Template, Publisher or Analytics Adapter)
npx @opengroow/groowhub-cli@0.17.0 describe video-1.0.0.tgz
npx @opengroow/groowhub-cli@0.1.0 validate index index.json

# Publisher packages (ADR-072)
npx @opengroow/groowhub-cli@0.1.0 validate publisher packages/publisher/postiz
npx @opengroow/groowhub-cli@0.1.0 validate index publishers.json --kind publisher
npx @opengroow/groowhub-cli@0.1.0 pack publisher packages/publisher/postiz --out dist [--index publishers.json]
```

Exit code 0 when valid, 1 otherwise; every problem is printed. `pack publisher` bundles `src/index.ts` into `dist/plugin.mjs`, adds `manifest.json` and `data/`, and runs `npm pack`; with `--index` it also writes the package's entry in a `publishers.json` (local trials only: in a release a maintainer adds the entry in a reviewed PR).

From the OpenGroow checkout, `pnpm publisher:pack <folder> --out ../groowhub/dist --index ../groowhub/publishers.json` runs the same command from source (see `docs/PUBLISHER_PLUGINS.md`).

## Versions

The CLI is a bundle of `packages/agent-templates` (`validate-package.ts`, `hub-index.ts`, ...) and `packages/publisher-sdk` (manifest and capabilities readers) taken at publication time. A package that uses a field added after that version is rejected as an unknown key: publish a new version with each change to a manifest reader, and pin the version in the hub CI. `esbuild` is the only runtime dependency (used by `pack`).

**0.17.0**: `validate template` refuses a Template declaring the `strategic_review` or `content_planning` Job without the Internal MCP tools and context provider it needs (ADR-098, see `docs/TEMPLATE_DEVELOPMENT.md`).

**0.15.0**: Presentation images (ADR-096). An Agent Template and a Bundled Recipe may declare `image`; any binary file no `image` declares is refused. `validate template` now **requires** them, for the Agent and for each Bundled Recipe (square for the Agent, recommended for a Recipe: a warning): add the images to every Template of a hub before pinning this version. New `describe <archive.tgz>`. A deployment that predates the feature refuses a Template that declares `image`.

**0.13.0** validates native MCP production declarations in version 4 Templates (ADR-094). The CLI rejects version 3 production declarations and the retired Recipe Provider catalogue. Non-production version 3 Templates remain valid.

**0.12.0**: `recipeProvider: true` on a `schemaVersion: 3` profile (ADR-093). A Template needs at least one Bundled Recipe or `recipeProvider`; the key is refused below version 3, must be `true`, and needs a single production Mission type named `produce_video` with no `fields`. Publish this release before any hub Template uses the key; a deployment that predates it refuses the Template.

**0.11.0**: Template profile `schemaVersion: 3` (ADR-092). A creative Mission type may declare `production: { server, produceTool }`; a recipe file of such a type carries `technicalRecipe` and `schemaVersion`; `default` is refused on a recipe declaration (no Default Recipe); a server named by `production` may not carry an External Job or a review of a Mission type without `production`. `validate template` refuses a `schemaVersion: 1` or `2` package. Move every Template of a hub to `schemaVersion: 3` when pinning this version.

**0.10.0**: Template profile `schemaVersion: 2` (ADR-091). `validate template` requires `kind` (`creative` or `operational`) on every Mission type and, for a creative one, `recipes` (Bundled Recipes: files under `recipes/`, exactly one `default: true`); it refuses a `schemaVersion: 1` package. Move every Template of a hub to `schemaVersion: 2` when pinning this version.

It replaces `@opengroow/template-validator` (last version 0.2.2, deprecated): `package` became `validate template`.

## Publishing

The code is not copied anywhere: `dist/cli.js` is bundled from the repository at publication time, so the published CLI is exactly the readers of the commit it is built from. The **Publish groowhub CLI** workflow does it on a tag:

```bash
# bump "version" in this package.json and merge to main: nothing else to do.
```

The workflow runs on the push to `main` that changes this `package.json`. It publishes the version when npm does not have it yet, then tags the commit `groowhub-cli@<version>`. A merge that leaves the version alone publishes nothing. To retry a failed publish, run the workflow by hand (`workflow_dispatch`).

There is no npm token: the workflow uses npm trusted publishing (OIDC), configured on npmjs.com for this package (Settings, Trusted Publisher, GitHub Actions; repository and workflow file `publish-groowhub-cli.yml`). Update that setting if the repository or the workflow file is renamed; the `repository` field of this package.json must also match the repository once it is public. Whoever can merge to `main` can publish.
