/**
 * Targeted, verified source patches for @muyajs/core@0.2.0 bundled via Vite/Vitest.
 * Fixes confirmed upstream data-corruption and crash bugs without forking the package:
 *  1. Unicode/Emoji OT retain length (code points vs Intl.Segmenter graphemes)
 *  2. Emoji UTF-16 surrogate pair backspace splitting
 *  3. Shift+Enter selection range IndexSizeError
 *  4. JsonState._emitStateChange try/finally so _isGoing never deadlocks
 *  5. History._change try/finally so _ignoreChange never deadlocks
 *  6. Editor.updateContents safe selection clamp + math/html preview refresh on undo
 *  7. Clipboard keydown ctrlKey / Control guard (stops Ctrl+C/S deleting multi-block selection)
 *  8. Clipboard copyHandler guard for singleton non-list blocks (code-block)
 *  9. Clipboard cutHandler task-list-item meta.checked initialization
 * 10. serializeAtxHeading guard against literal "undefined undefined"
 * 11. serializeCodeBlock dynamic fence length for nested ``` backticks
 * 12. updateRefLinkAndImage RegExp escaping for labels like `[a(]:`
 */

const PATCHES = [
  {
    name: 'unicode-ot-retain-codepoints',
    from: 'function Qi(e) {\n\treturn [...new Intl.Segmenter().segment(e)].length;\n}',
    to: 'function Qi(e) {\n\treturn [...e].length;\n}',
  },
  {
    name: 'backspace-surrogate-pair-safe',
    from:
      'if (e.range.end === n.offset) {\n\t\t\t\tc = !0, e.raw = e.raw.substring(0, e.raw.length - 1);\n\t\t\t\tbreak;\n\t\t\t}',
    to:
      'if (e.range.end === n.offset) {\n\t\t\t\tlet __del = 1;\n\t\t\t\tif (e.raw.length >= 2) {\n\t\t\t\t\tlet __lo = e.raw.charCodeAt(e.raw.length - 1), __hi = e.raw.charCodeAt(e.raw.length - 2);\n\t\t\t\t\tif (__lo >= 0xDC00 && __lo <= 0xDFFF && __hi >= 0xD800 && __hi <= 0xDBFF) __del = 2;\n\t\t\t\t}\n\t\t\t\tc = __del, e.raw = e.raw.substring(0, e.raw.length - __del);\n\t\t\t\tbreak;\n\t\t\t}',
  },
  {
    name: 'backspace-surrogate-offset-step',
    from:
      'if (c && (e.preventDefault(), this.text = sc(s), n.offset--, r.offset--, this.setCursor(n.offset, r.offset, !0)), u) {',
    to:
      'if (c && (e.preventDefault(), this.text = sc(s), n.offset = Math.max(0, n.offset - (typeof c == "number" ? c : 1)), r.offset = n.offset, this.setCursor(n.offset, r.offset, !0)), u) {',
  },
  {
    name: 'shift-enter-selection-cursor',
    from:
      'this.text = `${t.substring(0, n.offset)}\\n${t.substring(r.offset)}`, this.setCursor(n.offset + 1, r.offset + 1, !0);',
    to:
      'this.text = `${t.substring(0, n.offset)}\\n${t.substring(r.offset)}`, this.setCursor(n.offset + 1, n.offset + 1, !0);',
  },
  {
    name: 'jsonstate-emit-finally',
    from:
      'this._isGoing || (this._isGoing = !0, requestAnimationFrame(() => {\n\t\t\tlet e = this._operationCache.reduce(ry.type.compose), t = this.getState();\n\t\t\tthis.apply(e);\n\t\t\tlet n = this.getState();\n\t\t\tthis.muya.eventCenter.emit("json-change", {\n\t\t\t\top: e,\n\t\t\t\tsource: "user",\n\t\t\t\tprevDoc: t,\n\t\t\t\tdoc: n\n\t\t\t}), this._operationCache = [], this._isGoing = !1;\n\t\t}));',
    to:
      'this._isGoing || (this._isGoing = !0, requestAnimationFrame(() => {\n\t\t\ttry {\n\t\t\t\tif (this._operationCache.length === 0) return;\n\t\t\t\tlet e = this._operationCache.reduce(ry.type.compose), t = this.getState();\n\t\t\t\tthis.apply(e);\n\t\t\t\tlet n = this.getState();\n\t\t\t\tthis.muya.eventCenter.emit("json-change", {\n\t\t\t\t\top: e,\n\t\t\t\t\tsource: "user",\n\t\t\t\t\tprevDoc: t,\n\t\t\t\t\tdoc: n\n\t\t\t\t});\n\t\t\t} finally {\n\t\t\t\tthis._operationCache = [], this._isGoing = !1;\n\t\t\t}\n\t\t}));',
  },
  {
    name: 'history-change-finally',
    from:
      '}), this._lastRecorded = 0, this._ignoreChange = !0, this.muya.editor.updateContents(n, r, "user"), this._ignoreChange = !1, this.getLastSelection();',
    to:
      '}), this._lastRecorded = 0, this._ignoreChange = !0; try { this.muya.editor.updateContents(n, r, "user"); } finally { this._ignoreChange = !1; } this.getLastSelection();',
  },
  {
    name: 'update-contents-safe-cursor-and-preview',
    from:
      'if (o(a, e), t) {\n\t\t\tvar s;\n\t\t\tlet { anchorPath: e, anchor: n, focus: r, isSelectionInSameBlock: i } = t, a = (s = this.scrollPage) == null ? void 0 : s.queryBlock(e), o = Math.min(n.offset, r.offset), c = Math.max(n.offset, r.offset);\n\t\t\ti && a && a.isContent() ? a.setCursor(o, c, !0) : this.selection.setSelection(t);\n\t\t}',
    to:
      'if (o(a, e), this.scrollPage && this.scrollPage.breadthFirstTraverse((__b) => { if ((__b.blockName === "math-preview" || __b.blockName === "html-preview" || __b.blockName === "diagram-preview") && typeof __b.update === "function") { try { __b.update(); } catch {} } }), t) {\n\t\t\tvar s;\n\t\t\tlet { anchorPath: e, focusPath: __fp, anchor: n, focus: r, isSelectionInSameBlock: i } = t;\n\t\t\tlet a = Array.isArray(e) ? ((s = this.scrollPage) == null ? void 0 : s.queryBlock([...e])) : null;\n\t\t\tif (i && a && a.isContent() && n && r) {\n\t\t\t\tlet __max = typeof a.text == "string" ? a.text.length : 0;\n\t\t\t\tlet o = Math.max(0, Math.min(__max, Math.min(n.offset, r.offset))), c = Math.max(0, Math.min(__max, Math.max(n.offset, r.offset)));\n\t\t\t\ta.setCursor(o, c, !0);\n\t\t\t} else if (Array.isArray(e) && Array.isArray(__fp) && n && r) {\n\t\t\t\tlet __ab = this.scrollPage == null ? void 0 : this.scrollPage.queryBlock([...e]);\n\t\t\t\tlet __fb = this.scrollPage == null ? void 0 : this.scrollPage.queryBlock([...__fp]);\n\t\t\t\tif (__ab && __fb && __ab.isContent() && __fb.isContent()) {\n\t\t\t\t\tthis.selection.setSelection({ ...t, anchorBlock: __ab, focusBlock: __fb, anchor: { offset: Math.max(0, Math.min(__ab.text.length, n.offset)) }, focus: { offset: Math.max(0, Math.min(__fb.text.length, r.offset)) } });\n\t\t\t\t} else if (__ab && __ab.isContent()) {\n\t\t\t\t\tlet __off = Math.max(0, Math.min(__ab.text.length, n.offset));\n\t\t\t\t\t__ab.setCursor(__off, __off, !0);\n\t\t\t\t}\n\t\t\t}\n\t\t}',
  },
  {
    name: 'clipboard-keydown-ctrl-guard',
    from:
      'let { key: n, metaKey: r } = e, { isSelectionInSameBlock: i } = (t = this.selection.getSelection()) == null ? {} : t;\n\t\t\ti || /Alt|Option|Meta|Shift|CapsLock|ArrowUp|ArrowDown|ArrowLeft|ArrowRight/.test(n) || r || ((n === "Backspace" || n === "Delete") && e.preventDefault(), this.cutHandler());',
    to:
      'let { key: n, metaKey: r, ctrlKey: __ctrl, altKey: __alt } = e, { isSelectionInSameBlock: i } = (t = this.selection.getSelection()) == null ? {} : t;\n\t\t\ti || /Alt|Option|Meta|Control|Shift|CapsLock|Escape|Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|PageUp|PageDown|Home|End/.test(n) || r || __ctrl || __alt || ((n === "Backspace" || n === "Delete") && e.preventDefault(), this.cutHandler());',
  },
  {
    name: 'clipboard-copy-singleton-nonlist',
    from:
      'if (_ === v) if (/block-quote|table/.test(_.blockName)) g.push(_.getState());\n\t\telse {\n\t\t\tlet e = _.blockName === "task-list" ? "task-list-item" : "list-item", t = l.farthestBlock(e), n = d.farthestBlock(e), r = _.offset(t), i = _.offset(n), a = Math.min(r, i), o = Math.max(r, i), { name: s, meta: c, children: u } = _.getState();\n\t\t\tg.push({\n\t\t\t\tname: s,\n\t\t\t\tmeta: c,\n\t\t\t\tchildren: u.filter((e, t) => t >= a && t <= o)\n\t\t\t});\n\t\t}',
    to:
      'if (_ === v) if (!/bullet-list|order-list|task-list/.test(_.blockName)) g.push(_.getState());\n\t\telse {\n\t\t\tlet e = _.blockName === "task-list" ? "task-list-item" : "list-item", t = l.farthestBlock(e), n = d.farthestBlock(e), r = _.offset(t), i = _.offset(n), a = Math.min(r, i), o = Math.max(r, i), { name: s, meta: c, children: u } = _.getState();\n\t\t\tg.push({\n\t\t\t\tname: s,\n\t\t\t\tmeta: c,\n\t\t\t\tchildren: Array.isArray(u) ? u.filter((e, t) => t >= a && t <= o) : []\n\t\t\t});\n\t\t}',
  },
  {
    name: 'clipboard-cut-tasklist-meta-1',
    from:
      'let e = {\n\t\t\t\t\t\t\tname: r,\n\t\t\t\t\t\t\tchildren: [{\n\t\t\t\t\t\t\t\tname: "paragraph",\n\t\t\t\t\t\t\t\ttext: ""\n\t\t\t\t\t\t\t}]\n\t\t\t\t\t\t}, t = R.loadBlock(e.name).create(this.muya, e);',
    to:
      'let e = {\n\t\t\t\t\t\t\tname: r,\n\t\t\t\t\t\t\t...(r === "task-list-item" ? { meta: { checked: !1 } } : {}),\n\t\t\t\t\t\t\tchildren: [{\n\t\t\t\t\t\t\t\tname: "paragraph",\n\t\t\t\t\t\t\t\ttext: ""\n\t\t\t\t\t\t\t}]\n\t\t\t\t\t\t}, t = R.loadBlock(e.name).create(this.muya, e);',
  },
  {
    name: 'clipboard-cut-tasklist-meta-2',
    from:
      'let n = {\n\t\t\t\t\t\tname: e,\n\t\t\t\t\t\tchildren: [{\n\t\t\t\t\t\t\tname: "paragraph",\n\t\t\t\t\t\t\ttext: ""\n\t\t\t\t\t\t}]\n\t\t\t\t\t}, r = R.loadBlock(n.name).create(this.muya, n);',
    to:
      'let n = {\n\t\t\t\t\t\tname: e,\n\t\t\t\t\t\t...(e === "task-list-item" ? { meta: { checked: !1 } } : {}),\n\t\t\t\t\t\tchildren: [{\n\t\t\t\t\t\t\tname: "paragraph",\n\t\t\t\t\t\t\ttext: ""\n\t\t\t\t\t\t}]\n\t\t\t\t\t}, r = R.loadBlock(n.name).create(this.muya, n);',
  },
  {
    name: 'serialize-atx-heading-null-safe',
    from:
      'serializeAtxHeading(e, t) {\n\t\tlet { text: n } = e, r = n.match(/(#{1,6})(.*)/);\n\t\treturn `${t}${`${r == null ? void 0 : r[1]} ${r == null ? void 0 : r[2].trim()}`}\\n`;\n\t}',
    to:
      'serializeAtxHeading(e, t) {\n\t\tlet { text: n, meta: __m } = e, r = n.match(/^\\s{0,3}(#{1,6})(.*)/);\n\t\tif (!r) return n.trim() ? `${t}${"#".repeat((__m && __m.level) || 1)} ${n.trim()}\\n` : `${t}\\n`;\n\t\treturn `${t}${r[1]} ${r[2].trim()}\\n`;\n\t}',
  },
  {
    name: 'serialize-code-block-dynamic-fence',
    from:
      'serializeCodeBlock(e, t) {\n\t\tlet n = [], { text: r, meta: i } = e, a = r.split("\\n"), { type: o, lang: s } = i;\n\t\treturn o === "fenced" ? (n.push(`${t}${s ? `\\`\\`\\`${s}\\n` : "```\\n"}`), a.forEach((e) => {\n\t\t\tn.push(`${t}${e}\\n`);\n\t\t}), n.push(`${t}\\`\\`\\`\\n`)) : a.forEach((e) => {\n\t\t\tn.push(`${t}    ${e}\\n`);\n\t\t}), n.join("");\n\t}',
    to:
      'serializeCodeBlock(e, t) {\n\t\tlet n = [], { text: r, meta: i } = e, a = r.split("\\n"), { type: o, lang: s } = i;\n\t\tif (o === "fenced") {\n\t\t\tlet __runs = r.match(/`+/g) || [], __len = Math.max(3, ...__runs.map((x) => x.length + 1)), __f = "`".repeat(__len);\n\t\t\tn.push(`${t}${__f}${s || ""}\\n`);\n\t\t\ta.forEach((e) => { n.push(`${t}${e}\\n`); });\n\t\t\tn.push(`${t}${__f}\\n`);\n\t\t} else {\n\t\t\ta.forEach((e) => { n.push(`${t}    ${e}\\n`); });\n\t\t}\n\t\treturn n.join("");\n\t}',
  },
  {
    name: 'update-ref-link-escape-regex',
    from: 'updateRefLinkAndImage(e) {\n\t\tlet t = RegExp(`\\\\[${e}\\\\](?!:)`);',
    to: 'updateRefLinkAndImage(e) {\n\t\tlet __esc = String(e).replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&"), t = RegExp(`\\\\[${__esc}\\\\](?!:)`);',
  },
  {
    name: 'mermaid-v13-render-svg',
    from:
      'e === "mermaid" && (a.initialize({\n\t\tstartOnLoad: !1,\n\t\tsecurityLevel: "strict",\n\t\ttheme: i\n\t}), await a.parse(t), n.innerHTML = Zi(t, $e, !0), n.removeAttribute("data-processed"), await a.run({ nodes: [n] }));',
    to:
      'e === "mermaid" && await (async () => { a.initialize({ startOnLoad: !1, securityLevel: "strict", theme: i }); await a.parse(t); let __id = "mu-mmd-" + Math.random().toString(36).slice(2, 10), __res = await a.render(__id, t); n.innerHTML = __res && __res.svg ? __res.svg : ""; if (__res && typeof __res.bindFunctions === "function") __res.bindFunctions(n); })();',
  },
  {
    name: 'mermaid-v13-export-render-svg',
    from:
      'async renderMermaid() {\n\t\tlet e = this._exportContainer.querySelectorAll("code.language-mermaid");\n\t\tfor (let t of e) {\n\t\t\tlet e = t.parentNode, n = document.createElement("div");\n\t\t\tn.innerHTML = Zi(Yi(t.innerHTML), et, !0), n.classList.add("mermaid"), e.replaceWith(n);\n\t\t}\n\t\tlet t = await Cl("mermaid");\n\t\tt.initialize({\n\t\t\tstartOnLoad: !1,\n\t\t\tsecurityLevel: "strict",\n\t\t\ttheme: "default"\n\t\t}), await t.run({ nodes: [...this._exportContainer.querySelectorAll("div.mermaid")] }), this.muya && t.initialize({\n\t\t\tsecurityLevel: "strict",\n\t\t\ttheme: this.muya.options.mermaidTheme\n\t\t});\n\t}',
    to:
      'async renderMermaid() {\n\t\tlet e = [...this._exportContainer.querySelectorAll("code.language-mermaid")];\n\t\tif (e.length === 0) return;\n\t\tlet t = await Cl("mermaid");\n\t\tt.initialize({ startOnLoad: !1, securityLevel: "strict", theme: "default" });\n\t\tfor (let __code of e) {\n\t\t\tlet __pre = __code.parentNode, __raw = Yi(__code.textContent || ""), __div = document.createElement("div");\n\t\t\t__div.classList.add("mermaid");\n\t\t\ttry {\n\t\t\t\tlet __id = "mu-exp-mmd-" + Math.random().toString(36).slice(2, 10), __r = await t.render(__id, __raw);\n\t\t\t\t__div.innerHTML = __r && __r.svg ? __r.svg : "";\n\t\t\t} catch {\n\t\t\t\t__div.textContent = __raw;\n\t\t\t}\n\t\t\t__pre.replaceWith(__div);\n\t\t}\n\t\tthis.muya && t.initialize({ securityLevel: "strict", theme: this.muya.options.mermaidTheme });\n\t}',
  },
  {
    name: 'jsonstate-getmarkdown-respect-indentation',
    from:
      'getMarkdown() {\n\t\tlet e = this.getState();\n\t\treturn new Hv().generate(e);\n\t}',
    to:
      'getMarkdown() {\n\t\tlet e = this.getState(), __opt = this.muya && this.muya.options ? this.muya.options : {};\n\t\treturn new Hv({ listIndentation: __opt.listIndentation ?? 1, alignListIndentation: !!__opt.alignListIndentation }).generate(e);\n\t}',
  },
  {
    name: 'copy-handler-respect-indentation',
    from:
      'return i = new Hv().generate(g), a = cv(i, {',
    to:
      'return i = new Hv({ listIndentation: (this.muya && this.muya.options ? this.muya.options.listIndentation : 1) ?? 1, alignListIndentation: !!(this.muya && this.muya.options && this.muya.options.alignListIndentation) }).generate(g), a = cv(i, {',
  },
  {
    name: 'statetomarkdown-constructor-align-indent',
    from:
      'constructor({ listIndentation: e } = { listIndentation: 1 }) {\n\t\tt(this, "_listType", void 0), t(this, "_isLooseParentList", void 0), t(this, "_listIndentation", void 0), t(this, "_listIndentationCount", void 0), this._listType = [], this._isLooseParentList = !0, this._listIndentation = "number", e === "dfm" ? (this._listIndentation = "dfm", this._listIndentationCount = 4) : typeof e == "number" ? this._listIndentationCount = Math.min(Math.max(e, 1), 4) : this._listIndentationCount = 1;\n\t}',
    to:
      'constructor({ listIndentation: e, alignListIndentation: __align } = { listIndentation: 1, alignListIndentation: !1 }) {\n\t\tt(this, "_listType", void 0), t(this, "_isLooseParentList", void 0), t(this, "_listIndentation", void 0), t(this, "_listIndentationCount", void 0), t(this, "_alignListIndentation", !!__align), this._listType = [], this._isLooseParentList = !0, this._listIndentation = "number", e === "dfm" ? (this._listIndentation = "dfm", this._listIndentationCount = 4) : typeof e == "number" ? this._listIndentationCount = Math.min(Math.max(e, 1), 4) : this._listIndentationCount = 1;\n\t}',
  },
  {
    name: 'statetomarkdown-serialize-listitem-indent',
    from:
      'let e = o;\n\t\t\t(this._listIndentation === "dfm" && e > 99 || e > 999999999) && (e = 1), r.start++, u = `${e}${a || "."} `;\n\t\t}\n\t\tlet d = t + " ".repeat(u.length), f = "", { _listIndentation: p } = this;\n\t\treturn p === "dfm" ? f = " ".repeat(4 - u.length) : p === "number" && (f = " ".repeat(this._listIndentationCount - 1)), l === "task-list-item" && (u += e.meta.checked ? "[x] " : "[ ] "), n.push(`${t}${u}`), n.push(this.convertStatesToMarkdown(c, d, f).substring(d.length)), n.join("");',
    to:
      'let e = Number.isInteger(o) && o >= 0 ? o : 1;\n\t\t\t(this._listIndentation === "dfm" && e > 99 || e > 999999999) && (e = 1), r.start = e + 1, u = `${e}${a || "."} `;\n\t\t}\n\t\tlet d = t + " ".repeat(u.length), f = "", { _listIndentation: p } = this;\n\t\tf = this._alignListIndentation ? "" : (p === "dfm" ? " ".repeat(Math.max(0, 4 - u.length)) : " ".repeat(Math.max(0, this._listIndentationCount - u.length)));\n\t\treturn l === "task-list-item" && (u += e.meta.checked ? "[x] " : "[ ] "), n.push(`${t}${u}`), n.push(this.convertStatesToMarkdown(c, d, f).substring(d.length)), n.join("");',
  },
  {
    name: 'frontmenu-order-list-init-start',
    from:
      '}) : t === "order-list" ? s.meta = {\n\t\t\t\t\tdelimiter: d,\n\t\t\t\t\tloose: e\n\t\t\t\t} : s.meta = {',
    to:
      '}) : t === "order-list" ? s.meta = {\n\t\t\t\t\tstart: 1,\n\t\t\t\t\tdelimiter: d,\n\t\t\t\t\tloose: e\n\t\t\t\t} : s.meta = {',
  },
  {
    name: 'frontmenu-frontmatter-lang-map',
    from:
      'l = qi(bg.frontmatter), l.meta.style = s, l.meta.lang = /\\+-/.test(s) ? "yaml" : "json", c = R.loadBlock(n).create(t, l);',
    to:
      'l = qi(bg.frontmatter), l.meta.style = s, l.meta.lang = tv[s] || "yaml", c = R.loadBlock(n).create(t, l);',
  },
  {
    name: 'search-execall-safe-zero-length',
    from:
      'function Yy(e, t) {\n\tlet n, r = [], i = Jy(e, { lastIndex: 0 }), a = i.global;\n\tfor (; (n = i.exec(t)) && (r.push({\n\t\tmatch: n[0],\n\t\tsubMatches: n.slice(1),\n\t\tindex: n.index\n\t}), a););\n\treturn r;\n}',
    to:
      'function Yy(e, t) {\n\tlet n, r = [], i = Jy(e, { lastIndex: 0 }), a = i.global, __cap = 2000;\n\tfor (; (n = i.exec(t)) !== null && r.length < __cap;) {\n\t\tif (n[0].length === 0) {\n\t\t\tif (!a) break;\n\t\t\ti.lastIndex = n.index + 1;\n\t\t\tif (i.lastIndex > t.length) break;\n\t\t\tcontinue;\n\t\t}\n\t\tr.push({ match: n[0], subMatches: n.slice(1), index: n.index });\n\t\tif (!a) break;\n\t}\n\treturn r;\n}',
  },
  {
    name: 'search-escape-braces-and-unicode-word',
    from:
      'function Xy(e, t, n) {\n\tlet { isCaseSensitive: r, isWholeWord: i, isRegexp: a } = n, o = /[[\\]\\\\^$.|?*+()/]/g, s = null, c = t, l = "g";\n\tr || (l += "i"), a || (c = t.replace(o, (e) => e === "\\\\" ? "\\\\\\\\" : `\\\\${e}`)), i && (c = `\\\\b${c}\\\\b`);\n\ttry {\n\t\treturn s = new RegExp(c, l), Yy(s, e);\n\t} catch {\n\t\treturn [];\n\t}\n}',
    to:
      'function Xy(e, t, n) {\n\tlet { isCaseSensitive: r, isWholeWord: i, isRegexp: a } = n, o = /[[\\]\\\\^$.|?*+(){}\\/]/g, s = null, c = t, l = "gu";\n\tr || (l += "i"), a || (c = t.replace(o, (e) => e === "\\\\" ? "\\\\\\\\" : `\\\\${e}`));\n\tif (i) c = `(?<![\\\\p{L}\\\\p{N}_])(?:${c})(?![\\\\p{L}\\\\p{N}_])`;\n\ttry {\n\t\treturn s = new RegExp(c, l), Yy(s, e);\n\t} catch {\n\t\treturn [];\n\t}\n}',
  },
  {
    name: 'search-replace-per-match-and-preview-and-regexp',
    from:
      '\t_innerReplace(e, t) {\n\t\tif (!e.length) return;\n\t\tlet n = "", r = e[0].block, i = 0;\n\t\tfor (let a of e) {\n\t\t\tlet { start: e, end: o, block: s } = a;\n\t\t\tr !== s && (r && (r.text = n + r.text.substring(i)), n = "", i = 0, r = s), n += s.text.substring(i, e), n += t, i = o;\n\t\t}\n\t\tr.text = n + r.text.substring(i);\n\t}\n\treplace(e, t = {\n\t\tisSingle: !0,\n\t\tisRegexp: !1\n\t}) {\n\t\tlet { isSingle: n, isRegexp: r, ...i } = t, a = Object.assign({}, N, i), { matches: o, value: s, index: c } = this;\n\t\tif (o.length) {\n\t\t\tr && (e = Zy(o[c], e)), n ? this._innerReplace([o[c]], e) : this._innerReplace(o, e);\n\t\t\tlet t = c < o.length - 1 ? c : c - 1;\n\t\t\tthis.search(s, {\n\t\t\t\t...a,\n\t\t\t\thighlightIndex: n ? t : -1\n\t\t\t});\n\t\t}\n\t\treturn this;\n\t}',
    to:
      '\t_innerReplace(e, t, __isRegexp = !1) {\n\t\tif (!e.length) return;\n\t\tlet n = "", r = e[0].block, i = 0;\n\t\tconst __commit = (__blk, __txt) => { if (!__blk) return; __blk.text = __txt; typeof __blk.updatePreviewIfHave == "function" && __blk.updatePreviewIfHave(__txt); };\n\t\tfor (let a of e) {\n\t\t\tlet { start: e, end: o, block: s } = a;\n\t\t\tr !== s && (__commit(r, n + r.text.substring(i)), n = "", i = 0, r = s);\n\t\t\tn += s.text.substring(i, e);\n\t\t\tn += __isRegexp ? Zy(a, t) : t;\n\t\t\ti = o;\n\t\t}\n\t\t__commit(r, n + r.text.substring(i));\n\t}\n\treplace(e, t = {\n\t\tisSingle: !0,\n\t\tisRegexp: !1\n\t}) {\n\t\tlet { isSingle: n, isRegexp: r, ...i } = t, a = Object.assign({}, N, i, { isRegexp: r }), { matches: o, value: s, index: c } = this;\n\t\tif (o.length) {\n\t\t\tlet __safeIdx = c >= 0 && c < o.length ? c : 0;\n\t\t\tn ? this._innerReplace([o[__safeIdx]], e, r) : this._innerReplace(o, e, r);\n\t\t\tlet __nextIdx = __safeIdx < o.length - 1 ? __safeIdx : Math.max(0, __safeIdx - 1);\n\t\t\tthis.search(s, {\n\t\t\t\t...a,\n\t\t\t\thighlightIndex: n ? __nextIdx : -1\n\t\t\t});\n\t\t}\n\t\treturn this;\n\t}',
  },
  {
    name: 'inline-tokenizer-gate-math',
    from:
      '\t\tfor (let t of [\n\t\t\t"inline_code",\n\t\t\t"del",\n\t\t\t"emoji",\n\t\t\t"inline_math"\n\t\t]) {\n\t\t\tlet i = n[t].exec(e);',
    to:
      '\t\tfor (let t of [\n\t\t\t"inline_code",\n\t\t\t"del",\n\t\t\t"emoji",\n\t\t\t"inline_math"\n\t\t]) {\n\t\t\tif (t === "inline_math" && o && o.math === !1) continue;\n\t\t\tlet i = n[t].exec(e);',
  },
  {
    name: 'inline-tokenizer-gate-disable-html',
    from:
      '\t\tlet C = n.html_tag.exec(e), w;',
    to:
      '\t\tlet C = o && o.disableHtml ? null : n.html_tag.exec(e), w;',
  },
  {
    name: 'codeblock-insert-tab-ascii-spaces',
    from:
      '\tinsertTab() {\n\t\tlet { muya: e, text: t } = this, { tabSize: n } = e.options, r = "\\xA0".repeat(n), { start: i, end: a } = this.getCursor();',
    to:
      '\tinsertTab() {\n\t\tlet { muya: e, text: t } = this, { tabSize: n } = e.options, r = (this.blockName === "codeblock.content" ? " " : "\\xA0").repeat(n), { start: i, end: a } = this.getCursor();',
  },
];

export function patchMuyaIndexSource(code) {
  let out = code;
  const missing = [];
  for (const p of PATCHES) {
    if (!out.includes(p.from)) {
      missing.push(p.name);
      continue;
    }
    out = out.replace(p.from, () => p.to);
  }
  if (missing.length > 0) {
    throw new Error(`[patchMuyaSource] failed applying @muyajs/core patches: ${missing.join(', ')}`);
  }
  return out;
}
