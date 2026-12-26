const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
describe("embedded HTML source projection", () => {
  let editor, projection;

  beforeEach(async () => {
    const textGrammarPackage = await lumine.packages.activatePackage("language-text");
    await textGrammarPackage.resourceLoadPromise;

    await lumine.packages.activatePackage("ide-html");
    for (const name of ["language-html", "language-php", "language-blade", "language-gfm"])
      await lumine.packages.activatePackage(name);
    projection = require("../../lib/embedded-html");
    editor = lumine.workspace.buildTextEditor();
  });

  afterEach(() => editor?.destroy());

  it("does not copy or project a document with None", async (t) => {
    editor.setGrammar(lumine.grammars.nullGrammar);
    const snapshot = t.mock.method(editor.getBuffer(), "getTextSnapshot");
    assert.equal(await projection.getDocumentProjection(editor), null);
    assert.equal(snapshot.mock.callCount(), 0);
  });

  const project = async (scope, text) => {
    editor.setGrammar(lumine.grammars.grammarForScopeName(scope));
    editor.setText(text);
    assert.equal(await editor.whenGrammarSettled(), true);
    const transformed = (await projection.getDocumentProjection(editor)).text;
    assert.equal(transformed.length, text.length);
    for (let index = 0; index < text.length; index++) {
      if (text[index] === "\r" || text[index] === "\n")
        assert.equal(transformed[index], text[index]);
    }
    return transformed;
  };

  it("does not copy an unavailable embedded source and resumes after syntax recovers", async (t) => {
    await project("text.html.php", "<?php echo 1; ?>\n<div>fresh</div>");
    const result = {
      available: false,
      reason: "failure",
    };
    const availability = mock.fn(() => result);
    Object.defineProperty(editor, "getSyntaxAvailability", { value: availability });
    const snapshot = t.mock.method(editor.getBuffer(), "getTextSnapshot");
    assert.equal(await projection.getDocumentProjection(editor), null);
    assert.equal(snapshot.mock.callCount(), 0);
    const result2 = { available: true };
    availability.mock.mockImplementation(() => result2);
    assert.ok((await projection.getDocumentProjection(editor)).text.includes("<div>fresh</div>"));
  });

  it("keeps HTML on both sides of PHP and hides tags inside PHP strings", async () => {
    const text = '<div class="before"><?php echo "<script>fake</script>"; ?>after</div>\r\n<p ti';
    const transformed = await project("text.html.php", text);
    assert.equal(transformed.slice(0, text.indexOf("<?php")), '<div class="before">');
    assert.ok(!transformed.includes("script"));
    assert.ok(transformed.includes("after</div>\r\n<p ti"));
  });

  it("preserves UTF-16 positions across an astral character in hidden PHP", async () => {
    const text = '<?php $emoji = "😀"; ?>\n<input type="te">';
    const transformed = await project("text.html.php", text);
    assert.equal(transformed.indexOf("<input"), text.indexOf("<input"));
    assert.match(transformed.slice(0, text.indexOf("\n")), /^ +$/);
  });

  it("keeps Blade elements while masking expressions and directive arguments", async () => {
    const text = [
      '@if ($label === "<fake>")',
      '<div class="card">{{ "<script>fake</script>" }}</div>',
      "{{-- <aside>comment</aside> --}}",
      '<x-alert :message="$label" />',
      '<input type="te">',
      "@endif",
    ].join("\n");
    const transformed = await project("text.html.php.blade", text);
    assert.ok(transformed.includes('<div class="card">'));
    assert.ok(transformed.includes('<input type="te">'));
    assert.ok(!transformed.includes("<fake>"));
    assert.ok(!transformed.includes("script"));
    assert.ok(!transformed.includes("aside"));
    assert.ok(!transformed.includes("$label"));
  });

  it("projects Markdown HTML blocks and inline tags while hiding ordinary fenced code", async () => {
    const text = [
      "# Heading 😀",
      "",
      "```js",
      'const ignored = "<fake>";',
      "```",
      "",
      '<section class="card">hello</section>',
      "",
      'Inline <span title="greeting">text</span>.',
      "",
    ].join("\n");
    const transformed = await project("source.gfm", text);
    assert.ok(!transformed.includes("Heading"));
    assert.ok(!transformed.includes("fake"));
    assert.ok(transformed.includes('<section class="card">hello</section>'));
    assert.ok(transformed.includes('<span title="greeting">'));
    assert.ok(transformed.includes("</span>"));
    assert.equal(transformed.indexOf("<section"), text.indexOf("<section"));
  });

  it("leaves ordinary HTML unchanged", async () => {
    const text = '<script>const value = "<span>";</script>\n<div cl';
    assert.equal(await project("text.html.basic", text), text);
    assert.equal(projection.isEmbeddedDocument(editor), false);
  });

  it("gates HTML edits and diagnostics while retaining read-only enclosing geometry", async () => {
    await project("text.html.php", "<?php $value = '😀'; ?>\r\n<div class=\"old\">text</div>");
    const snapshot = await projection.getDocumentProjection(editor);
    assert.equal(snapshot.ownsPosition([0, 7]), false);
    assert.equal(snapshot.ownsPosition([1, 12]), true);
    const edit = {
      oldRange: [
        [1, 12],
        [1, 15],
      ],
      newText: "new",
    };
    assert.deepEqual(snapshot.mapEdits([edit])[0].oldRange.serialize(), edit.oldRange);
    assert.equal(
      snapshot.mapEdits([
        edit,
        {
          oldRange: [
            [0, 6],
            [0, 12],
          ],
          newText: "hidden",
        },
      ]),
      null,
    );
    assert.notEqual(
      snapshot.fromServerRange([
        [0, 0],
        [1, 15],
      ]),
      null,
    );
    assert.equal(
      snapshot.ownsRange([
        [0, 0],
        [1, 15],
      ]),
      false,
    );
    editor.insertText("changed");
    assert.equal(snapshot.isCurrent(), false);
    assert.equal(snapshot.mapEdits([edit]), null);
  });

  it("keeps a settled projection valid when one split closes", async () => {
    await project("text.html.php", "<?php echo 1; ?>\n<div>text</div>");
    const snapshot = await projection.getDocumentProjection(editor);
    const split = editor.copy();
    try {
      editor.destroy();
      assert.equal(snapshot.isCurrent(), true);
      split.getBuffer().append("changed");
      assert.equal(snapshot.isCurrent(), false);
    } finally {
      split.destroy();
    }
  });

  it("completes projected PHP, Blade and Markdown at their original document positions", async () => {
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const {
      LiveLspClient,
      fileUri,
      positionParams,
    } = require("../../spec/helpers/live-lsp-client");
    const main = lumine.packages.getActivePackage("ide-html").mainModule;
    let adapter;
    const registration = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return { dispose() {} };
      },
      getSessions: () => [],
      restart: async () => {},
    });
    const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "embedded-html-lsp-"));
    const client = new LiveLspClient(adapter, rootPath);
    try {
      await client.start();
      const fixtures = [
        ["text.html.php", "before.php", '<?php $text = "<fake>"; ?>\n<div cl'],
        ["text.html.php.blade", "before.blade.php", '@if ($text === "<fake>")\n<div cl\n@endif'],
        ["source.gfm", "before.md", '# Header\n\n```js\nconst text = "<fake>";\n```\n\n<div cl'],
      ];
      for (const [scope, name, text] of fixtures) {
        const transformed = await project(scope, text);
        const uri = fileUri(path.join(rootPath, name));
        client.open(uri, "html", transformed);
        const prefix = text.slice(0, text.indexOf("<div cl") + "<div cl".length).split("\n");
        const completion = await client.request(
          "textDocument/completion",
          positionParams(uri, prefix.length - 1, prefix.at(-1).length),
        );
        assert.equal(
          completion.items.some(({ label }) => label === "class"),
          true,
          scope,
        );
        client.closeDocument(uri);
      }
    } finally {
      await client.stop();
      registration.dispose();
      fs.rmSync(rootPath, { recursive: true, force: true });
    }
  });
});
