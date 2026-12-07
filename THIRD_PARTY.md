# Third-party credits

## Python example

The Python code, regression tests and review scenario were written for ChangeInbox. The example calls the public [ASE bulk builder](https://docs.ase-lib.org/_modules/ase/build/bulk.html) and the EMT calculator from an external ASE 3.29.0 installation. No ASE source or binaries are bundled. The example illustrates a choice in the calling application. ASE correctly returns a primitive cell by default.

The two original copper illustrations were rendered with v_ase 0.3.8 from the [ASE cell coordinates](examples/render_inputs.py). The [walkthrough](examples/README.md) explains the periodic copies shown on the boundaries. Neither ASE nor v_ase is a runtime dependency of the extension.

## Development tools

The extension runs on the VS Code API and bundles ChangeInbox’s Python modules and browser scripts. The build uses [esbuild](https://github.com/evanw/esbuild), [TypeScript](https://github.com/microsoft/TypeScript), [VS Code Extension Manager](https://github.com/microsoft/vscode-vsce) and development type definitions. Resolved versions and dependency license metadata are recorded in the [lockfile](extension/package-lock.json). The Python CLI uses the standard library. The Python tests use [pytest](https://github.com/pytest-dev/pytest).

The screenshots show the running extension in Visual Studio Code. Visual Studio Code is a Microsoft product. ChangeInbox is an independent project.
