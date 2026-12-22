import { createHash } from "node:crypto";

/**
 * Sets the theme before first paint: the visitor's stored choice, else the
 * data-default-theme of <html>, else dark. Any edit changes the CSP hash below.
 */
export const THEME_BOOTSTRAP_SCRIPT =
  '(function(){var r=document.documentElement,t=r.dataset.defaultTheme==="light"?"light":"dark";try{var s=localStorage.getItem("arman.theme");if(s==="light"||s==="dark")t=s}catch(e){}r.dataset.theme=t;r.style.colorScheme=t})();';

/**
 * The script-src source that authorizes the bootstrap script.
 */
export const THEME_BOOTSTRAP_CSP_SOURCE = `'sha256-${createHash("sha256").update(THEME_BOOTSTRAP_SCRIPT, "utf8").digest("base64")}'`;
