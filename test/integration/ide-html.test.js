const { describe, afterEach, it, beforeEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
const { resolveAdapterServer, serverContext } = require("../../spec/helpers/server-context");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { managedServer, stdioServer } = require("../../lib/server");
const resolveServerWithContext = (context, configuredPath) => {
  lumine.config.set(stdioServer.configuredPathKey, configuredPath);
  return resolveAdapterServer({ stdioServer }, context);
};
const resolveServer = (configuredPath, managedServer = null) =>
  resolveServerWithContext(
    serverContext({ rootPath: specDirectory, managedServer }),
    configuredPath,
  );

const registerAdapter = (serviceOptions = {}) => {
  let adapter;
  const main = lumine.packages.getActivePackage("ide-html").mainModule;
  const disposable = main.consumeIde({
    ...serviceOptions,
    registerAdapter(registered) {
      adapter = registered;
      return { dispose() {} };
    },
    getSessions: () => [],
    restart: async () => {},
  });
  return { adapter, disposable };
};

describe("ide-html server resolution", () => {
  afterEach(() => lumine.config.unset(stdioServer.configuredPathKey));

  it("prefers the configured path", async () => {
    const launch = await resolveServer(process.execPath);
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, ["--stdio"]);
    assert.equal(launch.cwd, specDirectory);
  });

  it("falls back to the bundled server module", async () => {
    const launch = await resolveServer("");
    assert.equal(launch.command, process.execPath);
    const bundled = require.resolve("vscode-langservers-extracted/bin/vscode-html-language-server");
    assert.deepEqual(launch.args, [bundled, "--stdio"]);
    assert.equal(launch.env.ELECTRON_RUN_AS_NODE, "1");
  });

  it("prefers a managed install over the bundled server", async () => {
    const managed = {
      modulePath: require.resolve("../../spec/helpers/server-context"),
      version: "9.9.9",
    };
    const launch = await resolveServer("", managed);
    assert.deepEqual(launch.args, [managed.modulePath, "--stdio"]);
    // Reported in the session details, so which copy is running is visible.
    assert.equal(launch.version, "9.9.9");
    assert.equal((await resolveServer(process.execPath, managed)).command, process.execPath);
  });

  it("declares the bundled floor so uninstall falls back", () => {
    // The dependency is always present, so removing the managed copy returns to
    // a working server rather than to none.
    assert.equal(managedServer.source, "npm");
    assert.equal(managedServer.bundled, true);
    assert.ok(managedServer.module.includes("node_modules/"));
  });
});

describe("ide-html adapter", () => {
  let adapter;
  let disposable;

  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-html");
    ({ adapter, disposable } = registerAdapter());
  });

  afterEach(async () => {
    disposable.dispose();
    await lumine.packages.deactivatePackage("ide-html");
  });

  it("registers every bundled HTML grammar with the language-server service", async () => {
    assert.equal(adapter.id, "ide-html");
    assert.deepEqual(adapter.grammarScopes, [
      "text.html.basic",
      "text.html.ejs",
      "text.html.erb",
      "text.html.mustache",
      "text.html.php",
      "text.html.php.blade",
      "source.gfm",
    ]);
    assert.deepEqual(adapter.documentSymbolScopes, [
      "text.html.basic",
      "text.html.ejs",
      "text.html.erb",
      "text.html.mustache",
    ]);
    assert.equal(adapter.languageIdForScope("text.html.erb"), "html");
    assert.deepEqual(adapter.settingsKeyPaths, ["ide-html"]);
    assert.equal(adapter.featuresKeyPath, "ide-html.features");
    assert.equal(adapter.stdioServer.configuredPathKey, "ide-html.serverPath");
    assert.equal(adapter.managedServer, undefined);
    assert.equal(adapter.stdioServer.allowShellWrapper, true);
    assert.deepEqual(adapter.restartKeyPaths, ["ide-html.customData"]);
    const launch = await resolveAdapterServer(adapter, serverContext({ rootPath: specDirectory }));
    assert.equal(launch.cwd, specDirectory);
    assert.equal(launch.transport, "stdio");
    assert.deepEqual(launch.args, [adapter.stdioServer.bundledModule(), "--stdio"]);
  });

  it("offers the managed server when IDE applies npm overrides", () => {
    const managed = registerAdapter({ supportsManagedNpmOverrides: true });
    try {
      assert.deepEqual(managed.adapter.managedServer, managedServer);
    } finally {
      managed.disposable.dispose();
    }
  });

  it("enables embedded languages, custom data, and the formatter during initialization", () => {
    lumine.config.set("ide-html.customData", ["config/html-data.json"]);
    assert.deepEqual(adapter.getInitializationOptions({ rootPath: specDirectory }), {
      provideFormatter: true,
      embeddedLanguages: { css: true, javascript: true },
      dataPaths: [
        pathToFileURL(path.join(specDirectory, "../lib/html-data.json")).href,
        pathToFileURL(path.join(specDirectory, "config", "html-data.json")).href,
      ],
    });
    lumine.config.set("ide-html.features.format", false);
    assert.equal(adapter.getInitializationOptions().provideFormatter, true);
    assert.equal(adapter.getSettings().html.format.enable, true);
  });

  it("transcribes completion, hover and formatter settings", () => {
    lumine.config.set("ide-html.html.attributeDefaultValue", "singlequotes");
    lumine.config.set("ide-html.html.hoverReferences", false);
    lumine.config.set("ide-html.html.format.wrapAttributes", "force-aligned");
    lumine.config.set("ide-html.html.format.wrapAttributesIndentSize", 6);
    lumine.config.set("ide-html.html.format.maxPreserveNewLines", 2);
    lumine.config.set("ide-html.html.format.endWithNewline", true);
    lumine.config.set("ide-html.html.format.indentScripts", "separate");
    lumine.config.set("ide-html.html.format.templating", ["erb", "handlebars"]);
    lumine.config.set("ide-html.html.format.indentInnerHtml", true);

    const html = adapter.getWorkspaceConfiguration("html");
    assert.equal(html.completion.attributeDefaultValue, "singlequotes");
    assert.equal(html.hover.references, false);
    assert.equal(html.format.wrapAttributes, "force-aligned");
    assert.equal(html.format.wrapAttributesIndentSize, 6);
    assert.equal(html.format.maxPreserveNewLines, 2);
    assert.equal(html.format.endWithNewline, true);
    assert.equal(html.format.indentScripts, "separate");
    assert.deepEqual(html.format.templating, ["erb", "handlebars"]);
    assert.equal(html.format.indentInnerHtml, true);
    assert.deepEqual(adapter.getWorkspaceConfiguration("css"), {});
    assert.deepEqual(adapter.getWorkspaceConfiguration("javascript"), {});
    assert.deepEqual(adapter.getWorkspaceConfiguration("js/ts"), {
      implicitProjectConfig: {},
    });
    assert.equal(adapter.getWorkspaceConfiguration("unknown"), undefined);
  });

  it("serves bundled data and only configured project custom-data files", async () => {
    const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "ide-html-data-"));
    const dataPath = path.join(rootPath, "html-data.json");
    fs.writeFileSync(dataPath, '{"version":1,"tags":[]}');
    lumine.config.set("ide-html.customData", ["html-data.json"]);
    const [bundledUri, uri] = adapter.getInitializationOptions({ rootPath }).dataPaths;

    const session = { rootPath };
    const bundled = JSON.parse(
      await adapter.handleServerRequest("html/customDataContent", [bundledUri], { session }),
    );
    assert.equal(
      bundled.tags.some(({ name }) => name === "svg"),
      true,
    );
    await assert.deepEqual(
      await adapter.handleServerRequest("html/customDataContent", [uri], { session }),
      '{"version":1,"tags":[]}',
    );
    await assert.rejects(
      adapter.handleServerRequest(
        "html/customDataContent",
        pathToFileURL(path.join(rootPath, "secret.json")).href,
        { session },
      ),
      { message: /unconfigured/ },
    );
    await assert.rejects(
      adapter.handleServerRequest("html/customDataContent", uri, {
        session: { rootPath: path.join(rootPath, "other-project") },
      }),
      { message: /unconfigured/ },
    );
    fs.rmSync(rootPath, { recursive: true, force: true });
  });

  it("leaves server validators available for grammar-scoped feature overrides", () => {
    assert.deepEqual(adapter.getWorkspaceConfiguration("html").validate, {
      scripts: true,
      styles: true,
    });
    lumine.config.set("ide-html.features.diagnostics", false);
    assert.deepEqual(adapter.getWorkspaceConfiguration("html").validate, {
      scripts: true,
      styles: true,
    });
  });

  it("keeps formatting of projected markup with its host language", () => {
    for (const scopeName of ["text.html.php", "text.html.php.blade", "source.gfm"]) {
      const editor = { getGrammar: () => ({ scopeName }) };
      lumine.config.set("ide-html.features.format", true);
      assert.equal(adapter.isFeatureAvailable("format", editor), false, scopeName);
      assert.equal(adapter.isFeatureAvailable("autocomplete", editor), true, scopeName);
    }
    const editor = { getGrammar: () => ({ scopeName: "text.html.basic" }) };
    assert.equal(adapter.isFeatureAvailable("format", editor), true);
  });

  it("offers switches for exactly the capabilities the server advertises", () => {
    const { configSchema } = require("../../package.json");
    assert.deepEqual(Object.keys(configSchema.features.properties), [
      "diagnostics",
      "autocomplete",
      "hover",
      "signature",
      "definition",
      "references",
      "symbols",
      "format",
      "rename",
    ]);
  });
});

describe("ide-html feature contracts", () => {
  const features = [
    "diagnostics",
    "autocomplete",
    "hover",
    "signature",
    "definition",
    "references",
    "symbols",
    "format",
    "rename",
  ];
  const definitions = require("../../package.json").configSchema.features.properties;

  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-html");
  });

  afterEach(async () => {
    for (const feature of features) lumine.config.unset(`ide-html.features.${feature}`);
    await lumine.packages.deactivatePackage("ide-html");
  });

  for (const feature of features) {
    it(`exposes ${feature} as an independent enabled-by-default switch`, () => {
      assert.equal(definitions[feature].type, "boolean");
      assert.equal(definitions[feature].default, true);
      const keyPath = `ide-html.features.${feature}`;
      assert.equal(lumine.config.get(keyPath), true);
      lumine.config.set(keyPath, false);
      assert.equal(lumine.config.get(keyPath), false);
    });
  }
});

describe("ide-html shared server resolution", () => {
  afterEach(() => lumine.config.unset(stdioServer.configuredPathKey));

  it("uses the configured server without reading an invalid managed installation", async () => {
    const getManagedServer = mock.fn(() => {
      throw new Error("The managed installation is corrupt.");
    });
    const context = serverContext({ rootPath: specDirectory, getManagedServer });
    const launch = await resolveServerWithContext(context, process.execPath);
    assert.equal(launch.command, process.execPath);
    assert.equal(launch.version, undefined);
    assert.equal(getManagedServer.mock.callCount(), 0);
  });

  it("reports an invalid managed installation before considering the bundled server", async () => {
    const getManagedServer = mock.fn(() => {
      throw new Error("The managed installation is corrupt.");
    });
    const context = serverContext({ rootPath: specDirectory, getManagedServer });
    await assert.rejects(resolveServerWithContext(context, ""), {
      message: "The managed installation is corrupt.",
    });
    assert.deepEqual(
      getManagedServer.mock.calls.map((call) => call.arguments),
      [[]],
    );
  });

  it("preserves an unavailable selection as null", async () => {
    const resolver = { select: mock.fn(async () => null) };
    assert.equal(await resolveServerWithContext({ rootPath: specDirectory, resolver }, ""), null);
  });
});
