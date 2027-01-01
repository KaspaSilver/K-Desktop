// The password eye toggle.
// ---------------------------------------------------------------------------
// Eye toggle (password reveal) — reusable via markup convention:
// <span class="password-field-wrap"><input type="password" …>
//   <button data-eye-toggle>…</button></span>
// A single document-level delegated handler (installed once from app.js)
// serves every such field, including Nextcloud's app-password input.
// ---------------------------------------------------------------------------

export const EYE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.3 12.3C4.4 7.7 8 5.2 12 5.2s7.6 2.5 9.7 7.1a.9.9 0 0 1 0 .8c-2.1 4.6-5.7 7.1-9.7 7.1s-7.6-2.5-9.7-7.1a.9.9 0 0 1 0-.8Z"/><circle cx="12" cy="12.7" r="3.1"/></svg>';
export const EYE_SLASH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 4 20.5 21"/><path d="M9.9 5.7A9.7 9.7 0 0 1 12 5.5c4 0 7.6 2.5 9.7 7.1a.9.9 0 0 1 0 .8 15.6 15.6 0 0 1-2.8 4M6.2 7.2a15.1 15.1 0 0 0-3.9 5.4.9.9 0 0 0 0 .8c2.1 4.6 5.7 7.1 9.7 7.1 1.5 0 3-.4 4.3-1.1"/><path d="M9.9 10.8a3.1 3.1 0 0 0 4.3 4.3"/></svg>';

let eyeToggleInstalled = false;

export function installEyeToggleDelegation() {
  if (eyeToggleInstalled) return;
  eyeToggleInstalled = true;
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-eye-toggle]");
    if (!button) return;
    const input = button.closest(".password-field-wrap")?.querySelector("input");
    if (!input) return;
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    button.innerHTML = reveal ? EYE_SLASH_SVG : EYE_SVG;
    button.setAttribute("aria-label", reveal ? "Hide password" : "Show password");
  });
}
