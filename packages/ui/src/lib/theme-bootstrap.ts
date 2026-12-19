import { createHash } from "node:crypto";

/**
 * Inline script that sets the theme before first paint.
 * It is fixed text: any edit changes the CSP hash below.
 */
export const THEME_BOOTSTRAP_SCRIPT =
  '(function(){var t="dark";try{if(localStorage.getItem("arman.theme")==="light")t="light"}catch(e){}var r=document.documentElement;r.dataset.theme=t;r.style.colorScheme=t})();';

/**
 * The script-src source that authorizes the bootstrap script.
 */
export const THEME_BOOTSTRAP_CSP_SOURCE = `'sha256-${createHash("sha256").update(THEME_BOOTSTRAP_SCRIPT, "utf8").digest("base64")}'`;
