const { overrides } = require("../package.json");

const serverModule = "vscode-langservers-extracted/bin/vscode-html-language-server";

// Where the editor can fetch a newer server than the one this package pins.
//
// An upgrade tier, not the only way in: the dependency below is always present,
// so uninstalling drops back to it and can never leave the user with nothing.
exports.managedServer = {
  source: "npm",
  displayName: "HTML Language Server",
  packages: ["vscode-langservers-extracted"],
  npmOverrides: overrides,
  module: `node_modules/${serverModule}`,
  bundled: true,
};

exports.stdioServer = {
  configuredPathKey: "ide-html.serverPath",
  bundledModule: () => require.resolve(serverModule),
  args: ["--stdio"],
  allowShellWrapper: true,
};
