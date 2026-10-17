import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/app/components/content-actions-menu.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;

// Exercise the component's event handlers and rerenders without a browser or DB.
function mount(items) {
  let cursor = 0;
  const slots = [], effects = [], listeners = new Map();
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useEffect(run) { effects.push(run); },
  };
  const exports = {};
  const Component = vm.runInNewContext(compiled + "\nexports.default", {
    exports,
    React: react,
    require: (name) => name === "react" ? react : { MoreHorizontal: () => null },
    window: { requestAnimationFrame: () => 1, cancelAnimationFrame() {} },
    document: { addEventListener: (name, handler) => listeners.set(name, handler), removeEventListener: (name) => listeners.delete(name) },
  });
  let cleanups = [];
  const trigger = { focus() {} };
  const inside = {};
  const root = { contains: (target) => target === inside || target === trigger };
  const render = () => {
    cleanups.forEach((cleanup) => cleanup?.()); cleanups = []; effects.length = 0; cursor = 0;
    const tree = Component({ label: "投稿の操作", items, busy: false });
    tree.props.ref.current = root;
    tree.props.children[0].props.ref.current = trigger;
    for (const effect of effects) cleanups.push(effect());
    return tree;
  };
  const menu = (tree) => tree.props.children.find((child) => child?.props?.role === "menu");
  return { render, menu, root, inside, listeners, trigger };
}

test("Touch-like null-relatedTarget blur must not remove an item before its click", () => {
  for (const label of ["トピックを変更", "運営非表示にする", "運営非表示を解除"]) {
    let calls = 0;
    const app = mount([{ label, run: () => { calls++; } }]);
    let tree = app.render();
    tree.props.children[0].props.onClick();
    tree = app.render();
    assert(app.menu(tree));
    // Some touch browsers blur the focused item without supplying a next focus target.
    tree.props.onBlur({ currentTarget: app.root, relatedTarget: null });
    tree = app.render();
    assert(app.menu(tree), "Menu must survive blur until the tap produces click");
    app.menu(tree).props.children[0].props.children[0].props.onClick();
    assert.equal(calls, 1);
    assert(!app.menu(app.render()), "Selection closes the menu");
  }
});

test("Menus close on outside pointer, known outside focus, Escape and Tab", () => {
  for (const action of ["pointer", "focus", "Escape", "Tab"]) {
    const app = mount([{ label: "操作", run() {} }]);
    app.render().props.children[0].props.onClick();
    const tree = app.render();
    if (action === "pointer") app.listeners.get("pointerdown")({ target: {} });
    else if (action === "focus") tree.props.onBlur({ currentTarget: app.root, relatedTarget: {} });
    else tree.props.onKeyDown({ key: action, stopPropagation() {} });
    assert(!app.menu(app.render()), action);
  }
});

test("Menu clicks do not bubble into parent Post navigation", () => {
  const app = mount([{ label: "操作", run() {} }]);
  const tree = app.render();
  assert.equal(tree.props["data-no-post-navigation"], true);
  let stopped = false;
  tree.props.onClick({ stopPropagation() { stopped = true; } });
  assert(stopped);
});
