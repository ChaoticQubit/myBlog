import { PREVIEW_CLOSE_MESSAGE, type PreviewVersion, previewAddress } from "@myblog/ui/lib/preview";

const LEAVES = "This link leaves your site. It works on the live site.";

/**
 * Runs in the preview document before anything else and keeps it inside the preview: every link
 * of the site goes to its preview address, and search, chat and forms send nothing and say where
 * they work. It listens ahead of the page's own handlers, so it also covers the first moment.
 */
export function previewScript(version: PreviewVersion): string {
  const base = JSON.stringify(previewAddress(version, "/"));
  return `(function(){
var base=${base},timer;
function say(text){var note=document.getElementById("preview-notice");if(!note)return;
if(note.matches(":popover-open"))note.hidePopover();note.showPopover();note.textContent=text;
clearTimeout(timer);timer=setTimeout(function(){note.hidePopover()},6000)}
function follow(event){
var link=event.target instanceof Element&&event.target.closest("a[href],area[href]");
if(!link||link.getAttribute("href").charAt(0)==="#"||event.button===2)return;
var url=new URL(link.href,location.href),path=url.pathname;
if(url.origin===location.origin&&path===location.pathname&&url.hash)return;
event.preventDefault();
if(url.origin!==location.origin)return say(${JSON.stringify(LEAVES)});
if(path!==base&&path.indexOf(base+"/")!==0){
if(path.indexOf(".")>-1&&path!=="/resume.pdf")return say("This file is made when the site is built. It works on the live site.");
path=path==="/"?base:base+path}
location.assign(path+url.search+url.hash)}
addEventListener("click",follow,true);
addEventListener("auxclick",follow,true);
addEventListener("submit",function(event){event.preventDefault();event.stopImmediatePropagation();
say("Forms and search work on the live site.")},true);
addEventListener("keydown",function(event){
if(event.key!=="Escape"||document.querySelector("dialog[open],[aria-expanded=true],:popover-open"))return;
parent.postMessage(${JSON.stringify(PREVIEW_CLOSE_MESSAGE)},location.origin)},true);
window.fetch=function(input){var url=String(input&&input.url||input),status=204;
if(url.indexOf("/api/search")>-1){status=503;say("Search works on the live site.")}
if(url.indexOf("/api/chat")>-1){status=503;say("Chat works on the live site.")}
return Promise.resolve(new Response(null,{status:status}))}})();`;
}
