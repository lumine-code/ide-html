const { resolveAdapterServer, serverContext } = require("./helpers/server-context");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { managedServer, stdioServer } = require("../lib/server");
const resolveServerWithContext = (context, configuredPath) => {
  lumine.config.set(stdioServer.configuredPathKey, configuredPath);
  return resolveAdapterServer({ stdioServer }, context);
};
const resolveServer = (configuredPath, managedServer = null) =>
  resolveServerWithContext(serverContext({ rootPath: __dirname, managedServer }), configuredPath);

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
    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toEqual(["--stdio"]);
    expect(launch.cwd).toBe(__dirname);
  });

  it("falls back to the bundled server module", async () => {
    const launch = await resolveServer("");
    expect(launch.command).toBe(process.execPath);
    const bundled = require.resolve("vscode-langservers-extracted/bin/vscode-html-language-server");
    expect(launch.args).toEqual([bundled, "--stdio"]);
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("prefers a managed install over the bundled server", async () => {
    const managed = {
      modulePath: require.resolve("./helpers/server-context"),
      version: "9.9.9",
    };
    const launch = await resolveServer("", managed);
    expect(launch.args).toEqual([managed.modulePath, "--stdio"]);
    // Reported in the session details, so which copy is running is visible.
    expect(launch.version).toBe("9.9.9");
    expect((await resolveServer(process.execPath, managed)).command).toBe(process.execPath);
  });

  it("declares the bundled floor so uninstall falls back", () => {
    // The dependency is always present, so removing the managed copy returns to
    // a working server rather than to none.
    expect(managedServer.source).toBe("npm");
    expect(managedServer.bundled).toBe(true);
    expect(managedServer.module).toContain("node_modules/");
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
    expect(adapter.id).toBe("ide-html");
    expect(adapter.grammarScopes).toEqual([
      "text.html.basic",
      "text.html.ejs",
      "text.html.erb",
      "text.html.mustache",
      "text.html.php",
      "text.html.php.blade",
      "source.gfm",
    ]);
    expect(adapter.documentSymbolScopes).toEqual([
      "text.html.basic",
      "text.html.ejs",
      "text.html.erb",
      "text.html.mustache",
    ]);
    expect(adapter.languageIdForScope("text.html.erb")).toBe("html");
    expect(adapter.settingsKeyPaths).toEqual(["ide-html"]);
    expect(adapter.featuresKeyPath).toBe("ide-html.features");
    expect(adapter.stdioServer.configuredPathKey).toBe("ide-html.serverPath");
    expect(adapter.managedServer).toBeUndefined();
    expect(adapter.stdioServer.allowShellWrapper).toBe(true);
    expect(adapter.restartKeyPaths).toEqual(["ide-html.customData"]);
    const launch = await resolveAdapterServer(adapter, serverContext({ rootPath: __dirname }));
    expect(launch.cwd).toBe(__dirname);
    expect(launch.transport).toBe("stdio");
    expect(launch.args).toEqual([adapter.stdioServer.bundledModule(), "--stdio"]);
  });

  it("offers the managed server when IDE applies npm overrides", () => {
    const managed = registerAdapter({ supportsManagedNpmOverrides: true });
    try {
      expect(managed.adapter.managedServer).toEqual(managedServer);
    } finally {
      managed.disposable.dispose();
    }
  });

  it("enables embedded languages, custom data, and the formatter during initialization", () => {
    lumine.config.set("ide-html.customData", ["config/html-data.json"]);
    expect(adapter.getInitializationOptions({ rootPath: __dirname })).toEqual({
      provideFormatter: true,
      embeddedLanguages: { css: true, javascript: true },
      dataPaths: [
        pathToFileURL(path.join(__dirname, "../lib/html-data.json")).href,
        pathToFileURL(path.join(__dirname, "config", "html-data.json")).href,
      ],
    });
    lumine.config.set("ide-html.features.format", false);
    expect(adapter.getInitializationOptions().provideFormatter).toBe(true);
    expect(adapter.getSettings().html.format.enable).toBe(true);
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
    expect(html.completion.attributeDefaultValue).toBe("singlequotes");
    expect(html.hover.references).toBe(false);
    expect(html.format.wrapAttributes).toBe("force-aligned");
    expect(html.format.wrapAttributesIndentSize).toBe(6);
    expect(html.format.maxPreserveNewLines).toBe(2);
    expect(html.format.endWithNewline).toBe(true);
    expect(html.format.indentScripts).toBe("separate");
    expect(html.format.templating).toEqual(["erb", "handlebars"]);
    expect(html.format.indentInnerHtml).toBe(true);
    expect(adapter.getWorkspaceConfiguration("css")).toEqual({});
    expect(adapter.getWorkspaceConfiguration("javascript")).toEqual({});
    expect(adapter.getWorkspaceConfiguration("js/ts")).toEqual({
      implicitProjectConfig: {},
    });
    expect(adapter.getWorkspaceConfiguration("unknown")).toBeUndefined();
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
    expect(bundled.tags.some(({ name }) => name === "svg")).toBe(true);
    await expectAsync(
      adapter.handleServerRequest("html/customDataContent", [uri], { session }),
    ).toBeResolvedTo('{"version":1,"tags":[]}');
    await expectAsync(
      adapter.handleServerRequest(
        "html/customDataContent",
        pathToFileURL(path.join(rootPath, "secret.json")).href,
        { session },
      ),
    ).toBeRejectedWithError(/unconfigured/);
    await expectAsync(
      adapter.handleServerRequest("html/customDataContent", uri, {
        session: { rootPath: path.join(rootPath, "other-project") },
      }),
    ).toBeRejectedWithError(/unconfigured/);
    fs.rmSync(rootPath, { recursive: true, force: true });
  });

  it("leaves server validators available for grammar-scoped feature overrides", () => {
    expect(adapter.getWorkspaceConfiguration("html").validate).toEqual({
      scripts: true,
      styles: true,
    });
    lumine.config.set("ide-html.features.diagnostics", false);
    expect(adapter.getWorkspaceConfiguration("html").validate).toEqual({
      scripts: true,
      styles: true,
    });
  });

  it("keeps formatting of projected markup with its host language", () => {
    for (const scopeName of ["text.html.php", "text.html.php.blade", "source.gfm"]) {
      const editor = { getGrammar: () => ({ scopeName }) };
      lumine.config.set("ide-html.features.format", true);
      expect(adapter.isFeatureAvailable("format", editor)).withContext(scopeName).toBe(false);
      expect(adapter.isFeatureAvailable("autocomplete", editor)).withContext(scopeName).toBe(true);
    }
    const editor = { getGrammar: () => ({ scopeName: "text.html.basic" }) };
    expect(adapter.isFeatureAvailable("format", editor)).toBe(true);
  });

  it("offers switches for exactly the capabilities the server advertises", () => {
    const { configSchema } = require("../package.json");
    expect(Object.keys(configSchema.features.properties)).toEqual([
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
  const definitions = require("../package.json").configSchema.features.properties;

  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-html");
  });

  afterEach(async () => {
    for (const feature of features) lumine.config.unset(`ide-html.features.${feature}`);
    await lumine.packages.deactivatePackage("ide-html");
  });

  for (const feature of features) {
    it(`exposes ${feature} as an independent enabled-by-default switch`, () => {
      expect(definitions[feature].type).toBe("boolean");
      expect(definitions[feature].default).toBe(true);
      const keyPath = `ide-html.features.${feature}`;
      expect(lumine.config.get(keyPath)).toBe(true);
      lumine.config.set(keyPath, false);
      expect(lumine.config.get(keyPath)).toBe(false);
    });
  }
});

describe("ide-html shared server resolution", () => {
  afterEach(() => lumine.config.unset(stdioServer.configuredPathKey));

  it("uses the configured server without reading an invalid managed installation", async () => {
    const getManagedServer = jasmine
      .createSpy("getManagedServer")
      .and.throwError("The managed installation is corrupt.");
    const context = serverContext({ rootPath: __dirname, getManagedServer });
    const launch = await resolveServerWithContext(context, process.execPath);
    expect(launch.command).toBe(process.execPath);
    expect(launch.version).toBeUndefined();
    expect(getManagedServer).not.toHaveBeenCalled();
  });

  it("reports an invalid managed installation before considering the bundled server", async () => {
    const getManagedServer = jasmine
      .createSpy("getManagedServer")
      .and.throwError("The managed installation is corrupt.");
    const context = serverContext({ rootPath: __dirname, getManagedServer });
    await expectAsync(resolveServerWithContext(context, "")).toBeRejectedWithError(
      "The managed installation is corrupt.",
    );
    expect(getManagedServer).toHaveBeenCalledOnceWith();
  });

  it("preserves an unavailable selection as null", async () => {
    const resolver = { select: jasmine.createSpy("select").and.resolveTo(null) };
    expect(await resolveServerWithContext({ rootPath: __dirname, resolver }, "")).toBeNull();
  });
});
