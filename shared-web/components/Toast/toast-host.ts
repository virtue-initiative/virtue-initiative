// WEB-010: a modal <dialog> sits in the browser's top layer and makes the rest of the page
// inert, so no z-index can put a toast above it. The toasts have to be inside the dialog
// opened last, which keeps them on top and clickable.
export function followOpenDialog(host: HTMLElement): () => void {
  // Open dialogs, oldest first. Document order says nothing about which one is on top.
  let open: Element[] = [];

  function place() {
    const now = [...document.querySelectorAll('dialog[open]')];
    open = [
      ...open.filter((dialog) => now.includes(dialog)),
      ...now.filter((dialog) => !open.includes(dialog)),
    ];
    const parent = open[open.length - 1] ?? document.body;
    if (host.parentElement !== parent) parent.appendChild(host);
  }

  const observer = new MutationObserver(place);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['open'],
  });
  place();
  return () => {
    observer.disconnect();
    host.remove();
  };
}
