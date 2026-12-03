// What an issue report's description starts with (WEB-064): space to write,
// then the page the user is on. Query strings and fragments are left out, since
// they can carry tokens.
export function issueReportPrefill() {
  return `\n\nPage: ${window.location.origin}${window.location.pathname}`;
}

/** Whether the user has written anything beyond the prefill. */
export function hasDescription(message: string, prefill: string) {
  const written = message.trim();
  return written !== '' && written !== prefill.trim();
}

/** Puts the cursor in the space above the page line while nothing is written yet. */
export function startAtTop(field: HTMLTextAreaElement, prefill: string) {
  if (field.value === prefill) field.setSelectionRange(0, 0);
}
