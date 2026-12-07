# ADR-096: Presentation images are package binaries, kept in file storage

**Status:** Accepted

## Context

Agent Templates and Bundled Recipes each carry a Presentation image, shipped inside the package so that OpenGroow and the GroowHub website show the same one for the same version. A package was a set of UTF-8 text files, passed whole as function arguments by every install path and stored one document per file. Images do not fit: `template:add` and `template:link` pass the package on a command line, a document is bounded, and so are action arguments.

## Options

- Inline the bytes (base64 or `bytes`) with the other files: no new step, but the command line and argument limits make it fail on ordinary packages.
- Keep the images outside the package (a showcase folder, or URLs in the hub index): not tied to a version, and a new key in `index.json` makes every deployed OpenGroow refuse the whole catalogue.
- Upload the images to Convex file storage first, and carry only a reference through installation.

## Decision

- `image` is optional in `profiles/opengroow.yml` and in a Recipe file, with no new profile `schemaVersion`. It is a path relative to the declaring file, inside the package. PNG, JPEG or WebP, checked on content, at most 512 KiB. A binary file is accepted only at a declared path.
- Images count in the existing package limits; no limit is raised.
- Images are uploaded to file storage before the installation. Install paths carry `path`, `storageId` and `sha256`; the server reads the bytes back to check format and size.
- A blob is deleted with its Template version, at once when the package is refused, and by a cleanup when an installation was interrupted.
- The installed package digest includes the `sha256` of images only, so a package without images keeps its digest.
- A Recipe's image is read from the current Template version through the Bundled Recipe. It is part of no Recipe Version and no Recipe Snapshot.
- For a hub Template not installed yet, the image shows only in the preview made from its verified download.
- `@opengroow/groowhub-cli` validates images and requires them to publish (a square one for the Agent Template, one for each Bundled Recipe), and describes a package archive as JSON with the product's readers, so nothing else has to read packages.

## Consequences

- A deployment that predates this refuses a Template version containing an image, so OpenGroow is released before the hub republishes its Templates. Installed Agents keep working.
- Installing a package with images takes an upload step on every path, and blobs have a lifecycle of their own to maintain.
