const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  LiveLspClient,
  fileUri,
  position,
  positionParams,
} = require("../../spec/helpers/live-lsp-client");

const registerAdapter = () => {
  let adapter;
  const main = lumine.packages.getActivePackage("ide-html").mainModule;
  const disposable = main.consumeIde({
    registerAdapter(registered) {
      adapter = registered;
      return { dispose() {} };
    },
    getSessions: () => [],
    restart: async () => {},
  });
  return { adapter, disposable };
};

describe("ide-html bundled server", () => {
  let adapter, client, disposable, rootPath;

  beforeEach(
    async () => {
      await lumine.packages.activatePackage("ide-html");
      ({ adapter, disposable } = registerAdapter());
      rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "ide-html-live-"));
      client = new LiveLspClient(adapter, rootPath);
    },
    { timeout: 20000 },
  );

  afterEach(
    async () => {
      await client.stop();
      disposable.dispose();
      fs.rmSync(rootPath, { recursive: true, force: true });
      await lumine.packages.deactivatePackage("ide-html");
    },
    { timeout: 20000 },
  );

  it(
    "exercises every advertised feature and the document lifecycle",
    { timeout: 20000 },
    async () => {
      const filePath = path.join(rootPath, "fixture.html");
      const source = [
        "<!doctype html>",
        "<html>",
        "<body>",
        "<style>.card { background: #ff0000; color: ; }</style>",
        "<script>",
        "function greet(name, punctuation) { return name + punctuation; }",
        'const message = greet("world", "!");',
        'const again = greet("friend", "?");',
        "const broken = ;",
        "</script>",
        '<section id="target"><span>hello</span></section>',
        '<a href="./page.html">next</a>',
        "</body>",
        "</html>",
        "",
      ].join("\n");
      fs.writeFileSync(filePath, source);
      const uri = fileUri(filePath);
      const { capabilities } = await client.start();
      client.open(uri, "html", source);

      assert.notEqual(capabilities.diagnosticProvider, undefined);
      assert.notEqual(capabilities.completionProvider, undefined);
      assert.equal(capabilities.hoverProvider, true);
      assert.notEqual(capabilities.signatureHelpProvider, undefined);
      assert.equal(capabilities.definitionProvider, true);
      assert.equal(capabilities.referencesProvider, true);
      assert.equal(capabilities.documentSymbolProvider, true);
      assert.equal(capabilities.documentFormattingProvider, true);
      assert.equal(capabilities.documentRangeFormattingProvider, true);
      assert.equal(capabilities.renameProvider, true);
      assert.equal(capabilities.documentHighlightProvider, true);
      assert.notEqual(capabilities.documentLinkProvider, undefined);
      assert.notEqual(capabilities.colorProvider, undefined);
      assert.equal(capabilities.foldingRangeProvider, true);
      assert.equal(capabilities.selectionRangeProvider, true);
      assert.equal(capabilities.linkedEditingRangeProvider, true);

      const completion = await client.request(
        "textDocument/completion",
        positionParams(uri, 10, 9),
      );
      assert.ok(completion.items.length > 0);
      const resolved = await client.request("completionItem/resolve", completion.items[0]);
      assert.equal(resolved.label, completion.items[0].label);

      const hover = await client.request("textDocument/hover", positionParams(uri, 10, 2));
      assert.ok(hover.contents.value.includes("section element"));

      const signature = await client.request(
        "textDocument/signatureHelp",
        positionParams(uri, 6, 30),
      );
      assert.ok(signature.signatures[0].label.includes("greet("));
      assert.equal(signature.activeParameter, 1);

      const definition = await client.request(
        "textDocument/definition",
        positionParams(uri, 6, 18),
      );
      assert.equal(definition[0].range.start.line, 5);

      const references = await client.request("textDocument/references", {
        ...positionParams(uri, 6, 18),
        context: { includeDeclaration: true },
      });
      assert.equal(references.length, 3);

      const symbols = await client.request("textDocument/documentSymbol", {
        textDocument: { uri },
      });
      assert.equal(
        symbols.some(({ name }) => name === "section#target"),
        true,
      );
      assert.equal(
        symbols.some(({ name }) => name === "greet"),
        true,
      );

      const highlights = await client.request(
        "textDocument/documentHighlight",
        positionParams(uri, 10, 2),
      );
      assert.equal(highlights.length, 2);

      const links = await client.request("textDocument/documentLink", {
        textDocument: { uri },
      });
      assert.ok(links[0].target.toLowerCase().includes("page.html"));

      const colors = await client.request("textDocument/documentColor", {
        textDocument: { uri },
      });
      assert.equal(colors.length, 1);
      const presentations = await client.request("textDocument/colorPresentation", {
        textDocument: { uri },
        color: colors[0].color,
        range: colors[0].range,
      });
      assert.ok(presentations.map(({ label }) => label).includes("#ff0000"));

      const folding = await client.request("textDocument/foldingRange", {
        textDocument: { uri },
      });
      assert.ok(folding.length > 0);

      const selection = await client.request("textDocument/selectionRange", {
        textDocument: { uri },
        positions: [position(10, 30)],
      });
      assert.notEqual(selection[0].parent, undefined);

      const linked = await client.request(
        "textDocument/linkedEditingRange",
        positionParams(uri, 10, 2),
      );
      assert.equal(linked.ranges.length, 2);

      const edits = await client.request("textDocument/formatting", {
        textDocument: { uri },
        options: { tabSize: 2, insertSpaces: true },
      });
      assert.ok(edits[0].newText.includes("  <section"));

      const rangeEdits = await client.request("textDocument/rangeFormatting", {
        textDocument: { uri },
        range: { start: position(1, 0), end: position(13, 7) },
        options: { tabSize: 2, insertSpaces: true },
      });
      assert.ok(rangeEdits.length > 0);

      const rename = await client.request("textDocument/rename", {
        ...positionParams(uri, 10, 2),
        newName: "article",
      });
      assert.deepEqual(
        rename.changes[uri].map(({ newText }) => newText),
        ["article", "article"],
      );

      const diagnostics = await client.request("textDocument/diagnostic", {
        textDocument: { uri },
      });
      assert.equal(diagnostics.kind, "full");
      assert.deepEqual(
        diagnostics.items.map(({ source }) => source),
        ["css", "javascript"],
      );

      const fixed = source
        .replace("color: ;", "color: red;")
        .replace("const broken = ;", "const broken = 1;");
      client.change(uri, fixed);
      const cleared = await client.request("textDocument/diagnostic", {
        textDocument: { uri },
      });
      assert.deepEqual(cleared.items, []);

      client.closeDocument(uri);
      const closed = await client.request("textDocument/diagnostic", {
        textDocument: { uri },
      });
      assert.deepEqual(closed.items, []);
    },
  );

  it("completes project-defined HTML custom data", { timeout: 20000 }, async (t) => {
    fs.writeFileSync(
      path.join(rootPath, "html-data.json"),
      JSON.stringify({
        version: 1,
        tags: [
          {
            name: "custom-panel",
            description: "Project panel element.",
            attributes: [{ name: "mode", values: [{ name: "compact" }, { name: "expanded" }] }],
          },
        ],
      }),
    );
    lumine.config.set("ide-html.customData", ["html-data.json"]);
    t.mock.method(adapter, "handleServerRequest");
    const filePath = path.join(rootPath, "custom.html");
    const source = "<custom-";
    fs.writeFileSync(filePath, source);
    const uri = fileUri(filePath);
    await client.start();
    assert.notEqual(adapter.handleServerRequest.mock.callCount(), 0);
    client.open(uri, "html", source);

    const completion = await client.waitFor(async () => {
      const result = await client.request("textDocument/completion", positionParams(uri, 0, 8));
      return result.items.some(({ label }) => label === "custom-panel") ? result : null;
    }, "HTML custom data");
    assert.ok(completion.items.map(({ label }) => label).includes("custom-panel"));
    assert.ok(completion.items.map(({ label }) => label).includes("svg"));
    assert.ok(completion.items.map(({ label }) => label).includes("div"));

    const values = '<custom-panel mode="">';
    client.change(uri, values);
    const modes = await client.request(
      "textDocument/completion",
      positionParams(uri, 0, values.indexOf('"') + 1),
    );
    assert.deepEqual(
      modes.items.map(({ label }) => label),
      ["compact", "expanded"],
    );
  });

  it(
    "supplements standard HTML with foreign markup and current attribute values",
    { timeout: 20000 },
    async () => {
      await client.start();
      const uri = fileUri(path.join(rootPath, "markup.html"));
      client.open(uri, "html", "<");
      const tags = await client.waitFor(async () => {
        const result = await client.request("textDocument/completion", positionParams(uri, 0, 1));
        return result.items.some(({ label }) => label === "svg") ? result : null;
      }, "bundled HTML data");
      const names = tags.items.map(({ label }) => label);
      for (const name of [
        "div",
        "search",
        "fencedframe",
        "svg",
        "path",
        "rect",
        "math",
        "mrow",
        "mfrac",
      ])
        assert.ok(names.includes(name), name);
      assert.ok(!names.includes("marquee"));

      const cases = [
        ['<div contenteditable="|">', ["true", "false", "plaintext-only"]],
        ['<div autocapitalize="|">', ["none", "sentences", "words", "characters"]],
        ['<html lang="|">', ["en", "pl", "de", "fr", "zh"]],
        [
          '<link rel="|">',
          ["stylesheet", "preload", "modulepreload", "icon", "compression-dictionary", "me"],
        ],
        ['<a rel="|">', ["noopener", "noreferrer", "nofollow", "me"]],
        ['<area rel="|">', ["noopener", "noreferrer", "nofollow", "me"]],
        ["<div |>", ["oncopy", "onpaste", "onwheel", "ontoggle", "class", "popover"]],
        ["<svg |>", ["viewBox", "width", "height"]],
        ["<svg><path |></path></svg>", ["d", "fill", "stroke-width"]],
        ['<math display="|">', ["inline", "block"]],
        ['<math><mo form="|">+</mo></math>', ["prefix", "infix", "postfix"]],
        ['<math><mo stretchy="|">(</mo></math>', ["true", "false"]],
        ['<button type="|">', ["button", "submit", "reset"]],
      ];
      for (const [source, expected] of cases) {
        const character = source.indexOf("|");
        client.change(uri, source.replace("|", ""));
        const result = await client.request(
          "textDocument/completion",
          positionParams(uri, 0, character),
        );
        const labels = result.items.map(({ label }) => label);
        for (const label of expected) assert.ok(labels.includes(label), `${source}: ${label}`);
        assert.ok(!labels.includes("innerText"), source);
        assert.ok(!labels.includes("ownerDocument"), source);
      }

      client.change(uri, '<div lang="en"></div>');
      const hover = await client.request("textDocument/hover", positionParams(uri, 0, 6));
      assert.ok(hover.contents.value.includes("lang"));
    },
  );

  it("completes, renames, and formats HTML at an untitled URI", { timeout: 20000 }, async () => {
    await client.start();
    const uri = "untitled:lumine-html-integration";
    client.open(uri, "html", "<di");
    const tags = await client.waitFor(async () => {
      const result = await client.request("textDocument/completion", positionParams(uri, 0, 3));
      return result.items.some(({ label }) => label === "svg") ? result : null;
    }, "untitled HTML completion");
    assert.ok(tags.items.map(({ label }) => label).includes("div"));

    client.change(uri, "<input ty>");
    const attributes = await client.request("textDocument/completion", positionParams(uri, 0, 9));
    const type = attributes.items.find(({ label }) => label === "type");
    assert.equal(type.insertTextFormat, 2);
    assert.equal(type.textEdit.newText, 'type="$1"');

    client.change(uri, '<input type="te">', 3);
    const values = await client.request("textDocument/completion", positionParams(uri, 0, 15));
    assert.ok(values.items.map(({ label }) => label).includes("text"));

    client.change(uri, "<div><span>text</span></div>", 4);
    const rename = await client.request("textDocument/rename", {
      ...positionParams(uri, 0, 2),
      newName: "section",
    });
    assert.deepEqual(Object.keys(rename.changes), [uri]);
    assert.deepEqual(
      rename.changes[uri].map(({ newText }) => newText),
      ["section", "section"],
    );

    const formatting = await client.request("textDocument/formatting", {
      textDocument: { uri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.ok(formatting.length > 0);
    assert.ok(
      formatting
        .map(({ newText }) => newText)
        .join("")
        .includes("<span>text</span>"),
    );
  });

  it(
    "keeps EJS, ERB, and Mustache syntax live under the HTML language ID",
    { timeout: 20000 },
    async () => {
      await client.start();
      const templates = [
        ["template.ejs", "text.html.ejs", "<div><%= user.name %></div>\n<sec"],
        ["template.erb", "text.html.erb", "<div><%= user.name %></div>\n<sec"],
        ["template.mustache", "text.html.mustache", "<div>{{user.name}}</div>\n<sec"],
      ];

      for (const [name, scope, source] of templates) {
        assert.equal(adapter.languageIdForScope(scope), "html");
        const filePath = path.join(rootPath, name);
        fs.writeFileSync(filePath, source);
        const uri = fileUri(filePath);
        client.open(uri, "html", source);
        const completion = await client.request(
          "textDocument/completion",
          positionParams(uri, 1, 4),
        );
        assert.ok(completion.items.map(({ label }) => label).includes("section"));
        const edits = await client.request("textDocument/formatting", {
          textDocument: { uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        assert.match(edits.map(({ newText }) => newText).join("\n"), /user\.name/);
        client.closeDocument(uri);
      }
    },
  );
});
