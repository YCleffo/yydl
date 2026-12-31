import { mountView } from "../renderer.js";
import "./pages.css";

export function motionAllowed(element) {
    return !!element?.animate && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export function slidePanel(panel, direction) {
    if (!direction || !motionAllowed(panel)) return;
    return panel.animate([{ opacity: .32, translate: direction * 16 + "px" }, { opacity: 1, translate: "0px" }], {
        duration: 210, easing: "cubic-bezier(.2,.75,.25,1)",
    });
}

const contentSlot = '[class*="CommonLayout_content__"]';
const pages = new Map();
const positions = new Map();
let active, animation, current, index, previous, listening, nativeFrame;
const routeName = () => /^#appya\/(stations|settings)$/.exec(window.location?.hash)?.[1];
const locationKey = () => (window.location?.pathname || "/") + (routeName() ? window.location.hash : "");

function slot() {
    return document.querySelector(contentSlot) || document.querySelector('[class*="Content_main__"]') ||
        document.querySelector("main") || document.querySelector('[class*="VibePage_root__"]') || document.body;
}

function attach(page) {
    if (page.host && page.host !== document.body && page.frame.isConnected && page.frame.parentNode === page.host) return;
    const host = slot();
    if (page.host === host && page.frame.parentNode === host) return;
    detach(page);
    page.host = host;
    if (host !== document.body) host.setAttribute("data-appya-host", "");
    if (page.wave || page.pendingWave) host.setAttribute("data-appya-standard-player", "");
    host.appendChild(page.frame);
}

function detach(page) {
    page.host?.removeAttribute("data-appya-host");
    page.host?.removeAttribute("data-appya-standard-player");
}

function discard() {
    if (!active) return;
    const page = active;
    active = null;
    const position = page.view.view.snapshot?.();
    if (position && page.key) {
        positions.set(page.key, position);
        if (positions.size > 32) positions.delete(positions.keys().next().value);
    }
    page.view.remove();
    detach(page);
    document.documentElement?.removeAttribute("data-appya-page");
    page.onChange?.(false);
}

function show(name, local = false) {
    const { component, options, onChange } = pages.get(name);
    const frame = document.createElement("div");
    frame.className = "appya-page-frame";
    frame.dataset.appyaOwned = "true";
    const page = active = {
        frame, onChange, local, name,
        origin: document.activeElement,
        key: window.navigation?.currentEntry?.key,
        wave: !!window.history?.state?.appYa?.wave,
    };
    function close() {
        if (active !== page || page.closing) return;
        if (!local && routeName() === name && window.history.state?.appYa?.page === name &&
            (window.navigation?.canGoBack ?? window.history.length > 1)) {
            page.closing = true;
            window.history.back();
            return;
        }
        if (!local && routeName()) window.history.replaceState(null, "", window.location.pathname + window.location.search);
        if (active === page) discard();
        if (page.origin?.isConnected) page.origin.focus?.({ preventScroll: true });
        syncPage();
    }
    function visitWave(link) {
        if (active !== page || !link?.click || link.isConnected === false) return false;
        page.pendingWave = performance.now() + 5000;
        page.host.setAttribute("data-appya-standard-player", "");
        link.click();
        return active === page;
    }
    page.close = close;
    attach(page);
    const props = { ...options, onClose: close, initialPage: positions.get(page.key) };
    if (name === "stations") {
        props.visitWave = visitWave;
        if (page.wave) props.readStations = refresh => options.readStations(refresh, true);
    }
    page.view = mountView(component, props, { target: frame });
    document.documentElement?.setAttribute("data-appya-page", name);
    onChange?.(true, close);
}

// Next integrates history.pushState with its own router. Use its public
// history path, never overwrite or copy the private React tree. Hash routes
// keep the current collection/playlist mounted, including its scroll offset.
// Only the Wave needs a regular layout: /settings is a valid local entry on
// reload and selects the normal footer without fetching a hidden feed.
function push(name) {
    const { location, history } = window;
    if (!history?.pushState || !location || !document.querySelector(contentSlot)) return false;
    const wave = active?.wave || (typeof window.next?.router?.push === "function" &&
        !!document.querySelector('[class*="DefaultLayout_rootNewVibe__"], [class*="Content_root_newVibe__"]') &&
        !document.querySelector('[class*="CommonLayout_playerBar__"], [data-test-id="PLAYERBAR_DESKTOP"]'));
    const base = wave ? "/settings" : location.pathname + location.search;
    history.pushState({ appYa: { page: name, wave } }, "", base + "#appya/" + name);
    return true;
}

function listen() {
    if (listening === window) return;
    listening = window;
    window.navigation?.addEventListener("currententrychange", syncPage);
    window.addEventListener("popstate", syncPage);
    window.addEventListener("hashchange", syncPage);
    window.addEventListener("click", event => {
        if (!active || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        const link = event.target?.closest?.('a, [role="link"]');
        if (!link?.closest?.('aside, [class*="NavbarDesktop_navigationGroup__"]') ||
            link.closest(".appya-sidebar-item") || link.target === "_blank" ||
            link.getAttribute("aria-disabled") === "true") return;
        // The selected native item has no href. Other links must keep the
        // current page visible until the destination actually commits.
        active.cancelledWave = null;
        if (!link.getAttribute("href")) {
            if (active.local) discard();
            else {
                window.history.pushState(null, "", window.location.pathname + window.location.search);
                syncPage();
            }
        }
    }, true);
}

// One commit and one animation per history entry, whether reached from the
// sidebar, keyboard, mouse, native app commands, or Back/Forward traversal.
export function syncPage(event) {
    const key = locationKey();
    const name = routeName();
    if (!name && active && ["/", "/home"].includes(window.location?.pathname) && event?.navigationType !== "traverse") {
        // Only an explicit station selection is allowed to wait for a Wave
        // remount. A superseded request must not close the newer AppYa page.
        if (active.pendingWave > performance.now()) {
            attach(active);
            return;
        }
        if (active.cancelledWave > performance.now()) {
            active.cancelledWave = null;
            active.wave = true;
            active.host.setAttribute("data-appya-standard-player", "");
            window.history.replaceState({ appYa: { page: active.name, wave: true } }, "", "/settings#appya/" + active.name);
            attach(active);
            return;
        }
    }
    if (current === key && (active?.local || active?.name === name)) {
        if (active) {
            attach(active);
            active.view?.view.sync?.();
        }
        return;
    }
    const next = window.navigation?.currentEntry?.index;
    const direction = index != null && next != null && index !== next ? Math.sign(next - index) : key === previous ? -1 : 1;
    const origin = active?.origin;
    const pending = active?.pendingWave || active?.cancelledWave;
    previous = current ?? event?.fromPath;
    current = key;
    index = next;
    animation?.cancel();
    discard();
    if (name && pages.has(name)) {
        show(name);
        active.cancelledWave = pending;
    }
    if (!name && origin?.isConnected && direction < 0) origin.focus?.({ preventScroll: true });
    if (!previous || (name && !active)) return;
    if (nativeFrame) window.cancelAnimationFrame(nativeFrame);
    if (active) animation = slidePanel(active.frame, direction);
    else if (window.requestAnimationFrame) {
        // Let React commit the destination first. Slide the Wave's foreground
        // instead of translating the containing block of its fixed canvas.
        nativeFrame = window.requestAnimationFrame(() => {
            nativeFrame = null;
            if (active || current !== key) return;
            const main = document.querySelector('[class*="Content_main__"]');
            const wave = window.location.pathname === "/" && main?.querySelector('[class*="VibePage_meta__"]');
            animation = slidePanel(wave || main, direction);
        });
    }
}

export function openPage(name, component, options, onChange) {
    pages.set(name, { component, options, onChange });
    listen();
    if (!current) {
        current = locationKey();
        index = window.navigation?.currentEntry?.index;
    }
    if (routeName() === name || push(name)) {
        syncPage();
    } else {
        // Embedded surfaces without a client history still use a single slot.
        animation?.cancel();
        discard();
        show(name, true);
        animation = slidePanel(active.frame, 1);
    }
    return active?.close;
}
