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
    a.file {
      color: var(--vscode-textLink-foreground);
      cursor: pointer;
      text-decoration: none;
      font-size: 12px;
    }
    a.file:hover { text-decoration: underline; }
    .empty { color: var(--vscode-descriptionForeground); padding: 8px 0; }
    .objects { margin: 8px 0 0; padding-left: 16px; color: var(--vscode-descriptionForeground); }
  </style>
</head>
<body>
  <h1 id="app-title"></h1>
  <p class="muted" id="app-dir"></p>
  <div class="toolbar">
    <input id="filter" type="search" placeholder="Filter measures, dimensions, sheets…" />
  </div>
  <section>
    <h2>Master measures</h2>
    <div id="measures"></div>
  </section>
  <section>
    <h2>Master dimensions</h2>
    <div id="dimensions"></div>
  </section>
  <section>
    <h2>Sheets & objects</h2>
    <div id="sheets"></div>
  </section>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const data = ${payload};
    const filterEl = document.getElementById("filter");
    document.getElementById("app-title").textContent = data.appTitle;
    document.getElementById("app-dir").textContent = data.directory;

    function matches(text, query) {
      return !query || text.toLowerCase().includes(query);
    }

    function copy(text) {
      vscode.postMessage({ type: "copy", text });
    }

    function openFile(path) {
      vscode.postMessage({ type: "open", path });
    }

    function render() {
      const query = (filterEl.value || "").trim().toLowerCase();
      renderMeasures(query);
      renderDimensions(query);
      renderSheets(query);
    }

    function renderMeasures(query) {
      const root = document.getElementById("measures");
      const items = data.measures.filter((item) =>
        matches([item.title, item.expression, item.description, item.tags.join(" ")].join(" "), query)
      );
      root.innerHTML = items.length ? items.map((item) => \`
        <article class="card">
          <div class="row">
            <div>
              <div class="title">\${escapeHtml(item.title)}</div>
              <div class="muted">\${escapeHtml(item.description || "No description")}</div>
            </div>
            <button data-copy="\${escapeAttr(item.expression)}">Copy</button>
          </div>
          <div class="expr">\${escapeHtml(item.expression)}</div>
          <div class="tags">\${item.tags.map((tag) => \`<span class="tag">\${escapeHtml(tag)}</span>\`).join("")}</div>
          <div><a class="file" data-open="\${escapeAttr(item.filePath)}">Open file</a></div>
        </article>
      \`).join("") : '<div class="empty">No master measures</div>';
    }

    function renderDimensions(query) {
      const root = document.getElementById("dimensions");
      const items = data.dimensions.filter((item) =>
        matches([item.title, item.fieldDefs.join(" "), item.description, item.tags.join(" ")].join(" "), query)
      );
      root.innerHTML = items.length ? items.map((item) => \`
        <article class="card">
          <div class="row">
            <div>
              <div class="title">\${escapeHtml(item.title)}</div>
              <div class="muted">\${escapeHtml(item.description || "No description")}</div>
            </div>
            <button data-copy="\${escapeAttr(item.fieldDefs.join(", "))}">Copy</button>
          </div>
          <div class="expr">\${escapeHtml(item.fieldDefs.join(", "))}</div>
          <div class="tags">\${item.tags.map((tag) => \`<span class="tag">\${escapeHtml(tag)}</span>\`).join("")}</div>
          <div><a class="file" data-open="\${escapeAttr(item.filePath)}">Open file</a></div>
        </article>
      \`).join("") : '<div class="empty">No master dimensions</div>';
    }

    function renderSheets(query) {
      const root = document.getElementById("sheets");
      const items = data.sheets.filter((item) =>
        matches([item.title, item.description, item.objects.map((object) => object.title + " " + object.type).join(" ")].join(" "), query)
      );
      root.innerHTML = items.length ? items.map((item) => \`
        <article class="card">
          <div class="row">
            <div>
              <div class="title">\${escapeHtml(item.title)}</div>
              <div class="muted">\${escapeHtml(item.description || "No description")} · \${item.objectCount} objects</div>
            </div>
            <a class="file" data-open="\${escapeAttr(item.filePath)}">Open file</a>
          </div>
          <ul class="objects">
            \${item.objects.map((object) => \`<li>\${escapeHtml(object.title)} <span class="muted">(\${escapeHtml(object.type)})</span></li>\`).join("")}
          </ul>
        </article>
      \`).join("") : '<div class="empty">No sheets</div>';
    }

    function escapeHtml(value) {
      return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function escapeAttr(value) {
      return escapeHtml(value).replace(/'/g, "&#39;");
    }

    document.body.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const copyValue = target.getAttribute("data-copy");
      const openValue = target.getAttribute("data-open");
      if (copyValue !== null) copy(copyValue);
      if (openValue) openFile(openValue);
    });

    filterEl.addEventListener("input", render);
    render();
  </script>
</body>
</html>`;
}
