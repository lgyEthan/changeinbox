# Third-party credits

## JavaScript example

[ms 2.1.3](https://github.com/vercel/ms/tree/2.1.3) is copyright © 2020 Vercel, Inc. and distributed under the MIT license. The [vendored module](examples/after/vendor/ms/index.js) and [license notice](examples/after/vendor/ms/license.md) match the upstream [source](https://github.com/vercel/ms/blob/2.1.3/index.js) and [license](https://github.com/vercel/ms/blob/2.1.3/license.md) byte for byte. The demo generator copies both files into the example checkout. The library is used only by the example.

The timeout client and the proposed edits are original teaching material. They do not represent a patch submitted to the upstream project.

## Development tools

The extension runs on the VS Code API and bundles ChangeInbox’s Python modules and browser scripts. The build uses [esbuild](https://github.com/evanw/esbuild), [TypeScript](https://github.com/microsoft/TypeScript), [VS Code Extension Manager](https://github.com/microsoft/vscode-vsce) and development type definitions. Resolved versions and dependency license metadata are recorded in the [lockfile](extension/package-lock.json). The Python CLI uses the standard library. The Python tests use [pytest](https://github.com/pytest-dev/pytest).

The screenshots show the running extension in Visual Studio Code. Visual Studio Code is a Microsoft product. ChangeInbox is an independent project.
