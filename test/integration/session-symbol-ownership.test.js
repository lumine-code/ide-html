const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { BufferedNodeProcess } = require("lumine");
const fs = require("fs");
const os = require("os");
const path = require("path");

const until = async (check, label) => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${label} timed out`);
};

describe("HTML document symbol ownership through the public hub", () => {
  let service, documentProvider, registry, root, editors, previousPaths;
  const peers = [
    "language-html",
    "language-gfm",
    "ide",
    "ide-html",
    "symbol-tree-sitter",
    "symbol",
  ];

  beforeEach(
    async () => {
      const textGrammarPackage = await lumine.packages.activatePackage("language-text");
      await textGrammarPackage.resourceLoadPromise;

      previousPaths = lumine.project.getPaths();
      root = fs.mkdtempSync(path.join(os.tmpdir(), "ide-html-symbol-ownership-"));
      editors = [];
      for (const name of peers) await lumine.packages.activatePackage(name);
      const ide = lumine.packages.getActivePackage("ide").mainModule;
      service = ide.provideIde();
      documentProvider = ide.provideDocumentSymbolProvider();
      registry = lumine.packages.getActivePackage("symbol").mainModule.provideSymbolRegistry();
      lumine.project.setPaths([root]);
    },
    { timeout: 30000 },
  );

  afterEach(
    async () => {
      for (const editor of editors) editor.destroy();
      for (const name of [...peers].reverse()) await lumine.packages.deactivatePackage(name);
      lumine.project.setPaths(previousPaths);
      await lumine.fileWatchClient.settlePendingTeardown();
      fs.rmSync(root, { recursive: true, force: true });
    },
    { timeout: 30000 },
  );

  const open = async (file, scope, text) => {
    const filePath = path.join(root, file);
    fs.writeFileSync(filePath, text);
    const editor = await lumine.workspace.open(filePath);
    editors.push(editor);
    editor.setGrammar(lumine.grammars.grammarForScopeName(scope));
    assert.equal(await editor.whenGrammarSettled(), true);
    registry.setDocumentSource(editor, null);
    const session = await until(async () => {
      const sessions = await service.activeSessionsForEditor(editor);
      return sessions.find(
        ({ adapter, state }) => adapter.id === "ide-html" && state === "running",
      );
    }, "running HTML session");
    return { editor, session };
  };

  for (const [label, markup] of [
    ["without embedded HTML", "Paragraph text.\n"],
    ["with embedded HTML", '<section id="embedded">Markup</section>\n'],
  ]) {
    it(
      `keeps Markdown heading symbols ${label} while the HTML backend is running`,
      { timeout: 30000 },
      async (t) => {
        const { editor, session } = await open(
          "readme.md",
          "source.gfm",
          `# Main\n\n## Details\n\n${markup}`,
        );
        assert.equal(session.capabilities.documentSymbolProvider, true);
        assert.equal(session.supports("textDocument/documentSymbol", editor), true);
        assert.equal(session.supports("textDocument/completion", editor), true);
        assert.equal(session.supports("textDocument/hover", editor), true);
        assert.deepEqual(documentProvider.getDocumentSymbolSources(editor), []);
        const request = t.mock.method(session, "request");
        assert.equal(
          await documentProvider.getDocumentSymbols(editor, { sourceId: "ide:ide-html" }),
          null,
        );
        const sources = await registry.listDocumentSources(editor);
        assert.ok(sources.map(({ id }) => id).includes("symbol-tree-sitter"));
        assert.ok(!sources.map(({ id }) => id).includes("ide:ide-html"));
        const symbols = await until(() => registry.getFileSymbols(editor), "Markdown symbols");
        assert.ok(symbols.map(({ name }) => name).includes("· Main"));
        assert.ok(symbols.map(({ name }) => name).includes("·· Details"));
        assert.equal(
          symbols.every(({ providerName }) => providerName === "Tree-sitter"),
          true,
        );
        assert.equal(registry.getDocumentSourceState(editor).source.id, "symbol-tree-sitter");
        assert.equal(
          request.mock.calls
            .map((call) => call.arguments)
            .some(([method]) => method === "textDocument/documentSymbol"),
          false,
        );
      },
    );
  }

  it(
    "uses native HTML language-server symbols in automatic selection",
    { timeout: 30000 },
    async () => {
      const { editor, session } = await open(
        "native.html",
        "text.html.basic",
        '<section id="native"><h1>Title</h1></section>\n',
      );
      assert.equal(session.launch.cwd, root);
      assert.equal(session.launch.transport, "stdio");
      assert.deepEqual(session.launch.args, [
        ...BufferedNodeProcess.getNodeExecArguments(),
        require.resolve("vscode-langservers-extracted/bin/vscode-html-language-server"),
        "--stdio",
      ]);
      const sources = await registry.listDocumentSources(editor);
      assert.equal(sources.find(({ id }) => id === "ide:ide-html").state, "ready");
      const symbols = await until(() => registry.getFileSymbols(editor), "native HTML symbols");
      assert.ok(symbols.length > 0);
      assert.equal(
        symbols.every(({ providerName }) => providerName === "HTML Language Server"),
        true,
      );
      assert.equal(registry.getDocumentSourceState(editor).source.id, "ide:ide-html");
    },
  );
});
