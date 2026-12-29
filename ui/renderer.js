import { createRenderer, nodeOps, patchProp } from "vue";

// Only create DOM nodes, including for static SVG. The compiler emits no static HTML strings.
// Keep Vue's native events, attributes, v-model, accessibility and SVG namespace handling.
export const { createApp } = createRenderer({
    insert: nodeOps.insert,
    remove: nodeOps.remove,
    createElement: nodeOps.createElement,
    createText: nodeOps.createText,
    createComment: nodeOps.createComment,
    setText: nodeOps.setText,
    setElementText: nodeOps.setElementText,
    parentNode: nodeOps.parentNode,
    nextSibling: nodeOps.nextSibling,
    setScopeId: nodeOps.setScopeId,
    querySelector: nodeOps.querySelector,
    patchProp(element, key, ...args) {
        if (key === "innerHTML" || key === ".innerHTML") throw Error("HTML injection is disabled");
        patchProp(element, key, ...args);
    },
});

// Each application owns only its mount point. The host can replace everything
// around it without Vue taking over the page, its router or its listeners.
export function mountView(component, props, { doc = document, target } = {}) {
    const root = target || doc.createElement("div");
    if (!target) {
        root.style.display = "contents";
        doc.body.appendChild(root);
    }
    const app = createApp(component, props);
    const view = app.mount(root);
    return {
        view,
        remove() {
            app.unmount();
            root.remove();
        },
    };
}

export function openDialog(component, props, onChange, origin = document.activeElement) {
    let active = true;
    function close() {
        if (!active) return;
        active = false;
        remove();
        onChange?.(false);
        if (origin?.isConnected) origin.focus?.({ preventScroll: true });
    }
    const { remove } = mountView(component, { ...props, onClose: close });
    onChange?.(true);
    return close;
}
