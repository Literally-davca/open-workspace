/**
 * Open Workspace <-> Craft WebAssembly Bridge
 * Injected into compiled Craft *-web index.html bundles during CI build.
 * Enables seamless Drive file loading, Ctrl+S saving, and live collab sync messages.
 */
(function initOpenWorkspaceCraftBridge() {
	if (typeof window === "undefined" || window.parent === window) return;

	function postToHost(type, payload) {
		try {
			window.parent.postMessage({ source: "ep-craft-wasm", type: type, payload: payload }, window.location.origin);
		} catch {
			// ignore cross-origin restrictions
		}
	}

	// Forward Ctrl+S / Cmd+S to Open Workspace host so saving integrates with Drive versions
	window.addEventListener(
		"keydown",
		function onKeyDown(e) {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
				e.preventDefault();
				postToHost("save-shortcut", {});
			}
		},
		true,
	);

	// Listen for host messages (load file bytes, apply remote collab sync, export request)
	window.addEventListener("message", function onHostMessage(event) {
		if (event.origin !== window.location.origin) return;
		var data = event.data;
		if (!data || data.source !== "ep-workspace-host") return;

		if (data.type === "load-file" && data.payload && data.payload.bytes) {
			try {
				var bytes = new Uint8Array(data.payload.bytes);
				var name = data.payload.name || "document";
				var file = new File([bytes], name, { type: data.payload.mime || "application/octet-stream" });
				// Dispatch synthetic drag-and-drop onto canvas so unmodified Craft egui/wgpu web apps open the file automatically.
				var canvas = document.querySelector("canvas") || document.body;
				var dt = new DataTransfer();
				dt.items.add(file);
				var dropEvent = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt });
				canvas.dispatchEvent(dropEvent);
				postToHost("file-loaded", { name: name, size: bytes.byteLength });
			} catch (err) {
				postToHost("error", { message: String(err) });
			}
		}

		if (data.type === "collab-sync" && typeof window.__epCraftApplySync === "function") {
			try {
				window.__epCraftApplySync(data.payload);
			} catch {
				// ignore
			}
		}
	});

	window.addEventListener("load", function () {
		postToHost("ready", { href: window.location.href });
	});
})();
