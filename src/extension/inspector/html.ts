import type { UnbuiltAppInspection } from "../../core/types";

export function renderInspectorHtml(
  inspection: UnbuiltAppInspection,
  nonce: string,
  cspSource: string,
): string {
  const payload = JSON.stringify(inspection).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Qlik Forge Inspector</title>
  <style>
    :root {
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
    }
    body { margin: 0; padding: 16px 18px 28px; }
    h1 { font-size: 16px; font-weight: 600; margin: 0 0 4px; }
    .muted { color: var(--vscode-descriptionForeground); margin: 0 0 14px; }
    .toolbar { display: flex; gap: 8px; margin-bottom: 16px; }
    input[type="search"] {
      flex: 1;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      padding: 6px 8px;
      outline: none;
    }
    input[type="search"]:focus { border-color: var(--vscode-focusBorder); }
    h2 {
      font-size: 12px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--vscode-descriptionForeground);
      margin: 18px 0 8px;
    }
    .card {
      border: 1px solid var(--vscode-panel-border);
      background: var(--vscode-sideBar-background);
      padding: 10px 12px;
      margin-bottom: 8px;
    }
    .row { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
    .title { font-weight: 600; }
    .expr {
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      background: var(--vscode-textCodeBlock-background);
      padding: 6px 8px;
      margin-top: 8px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .tag {
      border: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground);
      padding: 1px 6px;
      font-size: 11px;
    }
    button {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      border: none;
      padding: 4px 8px;
      cursor: pointer;
    }
    button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .empty { color: var(--vscode-descriptionForeground); padding: 8px 0; }
    .toolbar input { max-width: 720px; }
    .summary { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0 0 14px; }
    .summary a, a.name { color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: none; }
    .summary a:hover, a.name:hover { text-decoration: underline; }
    a:focus-visible, button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
    .card .muted { margin: 0; }
    .list { list-style: none; margin: 8px 0 0; padding: 0; }
    .list li { padding: 6px 0; border-top: 1px solid var(--vscode-panel-border); }
    .fields { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 4px 0 0; }
    .fields dt { color: var(--vscode-descriptionForeground); }
    .fields dd { margin: 0; word-break: break-word; }
    code { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
  </style>
</head>
<body>
  <h1 id="app-title"></h1>
  <p class="muted" id="app-dir"></p>
  <nav class="summary" id="summary"></nav>
  <div class="toolbar">
    <input id="filter" type="search" aria-label="Filter" placeholder="Filter script tabs, tables, charts, fields, expressions…" />
  </div>
  <main id="content"></main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const data = ${payload};
    const filterEl = document.getElementById("filter");
    const contentEl = document.getElementById("content");
    document.getElementById("app-title").textContent = data.appTitle;
    document.getElementById("app-dir").textContent = data.directory;

    const sections = [
      { id: "script", label: "Load script", one: "script tab", many: "script tabs", count: data.script ? data.script.sections.length : 0, render: renderScript },
      { id: "sheets", label: "Sheets & objects", one: "sheet", many: "sheets", count: data.sheets.length, render: renderSheets },
      { id: "measures", label: "Master measures", one: "master measure", many: "master measures", count: data.measures.length, render: renderMeasures },
      { id: "dimensions", label: "Master dimensions", one: "master dimension", many: "master dimensions", count: data.dimensions.length, render: renderDimensions },
      { id: "visualizations", label: "Master visualizations", one: "master visualization", many: "master visualizations", count: data.masterObjects.length, render: renderVisualizations },
    ];
    const present = sections.filter((section) => section.count > 0);
    const absent = sections.filter((section) => section.count === 0);

    document.getElementById("summary").innerHTML = present.map((section) =>
      \`<a href="#\${section.id}">\${section.count} \${section.count === 1 ? section.one : section.many}</a>\`
    ).join("");

    function render() {
      const query = filterEl.value.trim().toLowerCase();
      const html = present.map((section) => {
        const inner = section.render(query);
        return inner ? \`<section id="\${section.id}"><h2>\${escapeHtml(section.label)}</h2>\${inner}</section>\` : "";
      }).join("");
      const missing = absent.length && !query
        ? \`<p class="empty">Not in the local files: \${escapeHtml(absent.map((section) => section.label.toLowerCase()).join(", "))}.</p>\`
        : "";
      contentEl.innerHTML = (html || (query ? '<p class="empty">Nothing matches the filter.</p>' : "")) + missing;
    }

    function matches(parts, query) {
      return !query || parts.join(" ").toLowerCase().includes(query);
    }

    function link(label, path, target) {
      const line = target && target.line ? \` data-line="\${target.line}"\` : "";
      const find = target && target.find ? \` data-find="\${escapeHtml(target.find)}"\` : "";
      return \`<a class="name" href="#" data-open="\${escapeHtml(path)}"\${line}\${find}>\${escapeHtml(label)}</a>\`;
    }

    function renderScript(query) {
      const script = data.script;
      const tabs = script.sections.filter((tab) => matches([tab.title], query));
      const lists = [
        ["Connections", script.connections],
        ["Reads from", script.reads],
        ["Writes to", script.writes],
      ].map(([label, names]) => [label, names.filter((name) => matches([name], query))])
        .filter(([, names]) => names.length);
      const rows = lists.map(([label, names]) =>
        \`<dt>\${label}</dt><dd>\${names.map((name) => \`<div><code>\${escapeHtml(name)}</code></div>\`).join("")}</dd>\`
      ).join("");
      if (!tabs.length && !rows) return "";
      return \`<article class="card">
        <div class="row">
          <div>\${link("Open load script", script.filePath)}</div>
          <span class="muted">\${countLines(script.lineCount)}</span>
        </div>
        \${rows ? \`<dl class="fields">\${rows}</dl>\` : ""}
        <ul class="list">\${tabs.map((tab) =>
          \`<li class="row">\${link(tab.title, script.filePath, { line: tab.line })}<span class="muted">\${countLines(tab.lineCount)}</span></li>\`
        ).join("")}</ul>
      </article>\`;
    }

    function countLines(count) {
      return count + (count === 1 ? " line" : " lines");
    }

    function renderSheets(query) {
      return data.sheets.map((sheet) => {
        const whole = matches([sheet.title, sheet.description], query);
        const objects = whole ? sheet.objects : sheet.objects.filter((object) => matches(objectText(object), query));
        if (!whole && !objects.length) return "";
        const details = [sheet.description, sheet.objectCount === 1 ? "1 object" : sheet.objectCount + " objects"].filter(Boolean).join(" · ");
        return \`<article class="card">
          <div class="title">\${link(sheet.title, sheet.filePath)}</div>
          <div class="muted">\${escapeHtml(details)}</div>
          \${objects.length ? \`<ul class="list">\${objects.map((object) => \`<li>\${renderObject(object, sheet.filePath)}</li>\`).join("")}</ul>\` : ""}
        </article>\`;
      }).join("");
    }

    function renderVisualizations(query) {
      return data.masterObjects
        .filter((object) => matches([object.description, ...objectText(object)], query))
        .map((object) => \`<article class="card">
          \${renderObject(object, object.filePath)}
          \${object.description ? \`<div class="muted">\${escapeHtml(object.description)}</div>\` : ""}
        </article>\`).join("");
    }

    function objectText(object) {
      return [object.title, object.type, ...[...object.dimensions, ...object.measures].flatMap((field) => [field.label, field.expression])];
    }

    function renderObject(object, filePath) {
      const untitled = object.title === object.id;
      const note = [untitled ? "" : object.type, untitled ? "no title, id " + object.id : "", object.masterObjectId ? "master visualization" : ""].filter(Boolean).join(" · ");
      const rows = [["Dimensions", object.dimensions], ["Measures", object.measures]]
        .filter(([, fields]) => fields.length)
        .map(([label, fields]) => \`<dt>\${label}</dt><dd>\${fields.map(renderField).join("")}</dd>\`)
        .join("");
      return \`<div>\${link(untitled ? "Untitled " + object.type : object.title, filePath, { find: object.id })} <span class="muted">\${escapeHtml(note)}</span></div>
        \${rows ? \`<dl class="fields">\${rows}</dl>\` : ""}\`;
    }

    function renderField(field) {
      const expression = field.expression && field.expression !== field.label ? \` <code>\${escapeHtml(field.expression)}</code>\` : "";
      const master = field.masterItemId ? ' <span class="muted">master item</span>' : "";
      return \`<div>\${escapeHtml(field.label)}\${expression}\${master}</div>\`;
    }

    function renderMeasures(query) {
      return renderMasterItems(data.measures, (item) => item.expression, query);
    }

    function renderDimensions(query) {
      return renderMasterItems(data.dimensions, (item) => item.fieldDefs.join(", "), query);
    }

    function renderMasterItems(items, expressionOf, query) {
      return items
        .filter((item) => matches([item.title, expressionOf(item), item.description, ...item.tags], query))
        .map((item) => \`<article class="card">
          <div class="row">
            <div>
              <div class="title">\${link(item.title, item.filePath, { find: item.id })}</div>
              <div class="muted">\${escapeHtml(item.description || "No description")}</div>
            </div>
            <button data-copy="\${escapeHtml(expressionOf(item))}">Copy</button>
          </div>
          <div class="expr">\${escapeHtml(expressionOf(item))}</div>
          \${item.tags.length ? \`<div class="tags">\${item.tags.map((tag) => \`<span class="tag">\${escapeHtml(tag)}</span>\`).join("")}</div>\` : ""}
        </article>\`).join("");
    }

    function escapeHtml(value) {
      return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    contentEl.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.dataset.copy !== undefined) {
        vscode.postMessage({ type: "copy", text: target.dataset.copy });
      }
      if (target.dataset.open) {
        event.preventDefault();
        vscode.postMessage({
          type: "open",
          path: target.dataset.open,
          line: target.dataset.line ? Number(target.dataset.line) : undefined,
          find: target.dataset.find,
        });
      }
    });

    filterEl.addEventListener("input", render);
    render();
  </script>
</body>
</html>`;
}
