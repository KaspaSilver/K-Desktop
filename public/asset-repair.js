// Styles or scripts that never arrived, repaired by themselves (owner, 2026-11-26: desktop.kachat.app
// showed the bare page, unstyled; and again 2026-12-02, in the seconds after a release). Right after a
// deploy, before the new files reach every Cloudflare location, a browser can ask for the new
// stylesheet and be told it isn't there (functions/assets/_middleware.js; before that, it got the
// app's page under the file's name and kept it). The app's stylesheet always sets --dock-inset on the
// root; when the page has loaded and that is empty, the styles are missing. A built script or
// stylesheet that fails to load is caught as it fails.
//
// Then: the service worker's caches are emptied (an older worker serves its copy without asking), and
// every few seconds the page is asked for afresh and each built file it names is fetched past the
// browser's cache. Only once all of them have really arrived does the page reload, so it finds them
// in the cache. It used to reload once without looking and then wait a minute, and stayed bare when
// the file came a few seconds later. Meanwhile a bare page says K is updating.
//
// Never a reload loop: files that did arrive and still leave the page broken are reloaded for after
// 5, 15, 45 and then 60 seconds, six times at most, and the looking ends after ten minutes.
// Written in old JavaScript, like browser-check.js. A file, not inline, for the CSP (DSK-014).
(function () {
  var KEY = "kachat-asset-repair-v2";
  var MAX_RELOADS = 6;
  var GIVE_UP_MS = 600000;
  var running = false;
  var startedAt = 0;
  var looks = 0;
  var arrived = {};
  var failed = [];
  var notice = null;
  var done = false;

  function stylesMissing() {
    try {
      return !getComputedStyle(document.documentElement).getPropertyValue("--dock-inset").replace(/\s/g, "");
    } catch (e) {
      return false;
    }
  }

  /** A built file's full address, or "" for anything else. */
  function builtFile(url) {
    try {
      var parsed = new URL(url, location.href);
      return parsed.origin === location.origin && parsed.pathname.indexOf("/assets/") !== -1 ? parsed.href : "";
    } catch (e) {
      return "";
    }
  }
  function addFile(list, url) {
    var file = builtFile(url);
    if (file && list.indexOf(file) === -1) list.push(file);
  }
  /** The built files this page asked for. */
  function ownFiles() {
    var out = [];
    var nodes = document.querySelectorAll('link[rel="stylesheet"][href], link[rel="modulepreload"][href], script[src]');
    for (var i = 0; i < nodes.length; i += 1) addFile(out, nodes[i].href || nodes[i].src);
    return out;
  }
  /** The built files a page's markup names. */
  function filesIn(html) {
    var out = [];
    var re = /(?:href|src)="([^"]*\/assets\/[^"]+\.(?:js|css))"/g;
    var match;
    while ((match = re.exec(html))) addFile(out, match[1]);
    return out;
  }

  // Reloads so far, kept for this tab; ten minutes without one starts again.
  function reloads() {
    var saved = JSON.parse(sessionStorage.getItem(KEY) || "null");
    return saved && Date.now() - saved.at < GIVE_UP_MS ? saved : { at: 0, count: 0 };
  }
  function waitBeforeReload(saved) {
    if (!saved.count) return 0;
    return Math.max(0, saved.at + Math.min(60000, 5000 * Math.pow(3, saved.count - 1)) - Date.now());
  }

  // Drawn with element styles: the page has no stylesheet, and the CSP has no inline scripts.
  function say(title, text) {
    if (!document.body) return;
    if (!notice) {
      notice = document.createElement("div");
      notice.setAttribute("role", "status");
      var s = notice.style;
      s.position = "fixed"; s.top = "0"; s.right = "0"; s.bottom = "0"; s.left = "0"; s.zIndex = "2147483647";
      s.display = "flex"; s.flexDirection = "column"; s.alignItems = "center"; s.justifyContent = "center";
      s.padding = "24px"; s.textAlign = "center"; s.background = "#0b1210"; s.color = "#ffffff";
      s.fontFamily = "-apple-system, system-ui, sans-serif";
      notice.appendChild(document.createElement("strong"));
      notice.appendChild(document.createElement("span"));
      notice.firstChild.style.fontSize = "20px";
      notice.lastChild.style.marginTop = "8px";
      notice.lastChild.style.fontSize = "15px";
      notice.lastChild.style.color = "#9fb0ab";
      document.body.appendChild(notice);
    }
    notice.firstChild.textContent = title;
    notice.lastChild.textContent = text;
  }

  function sayUpdating() { say("K is updating", "This page opens by itself in a moment."); }

  /** Whether `url` is really there, read to the end so the browser keeps it for the reload. */
  function fetchFile(url) {
    if (arrived[url]) return Promise.resolve(true);
    return fetch(url, { cache: "reload", credentials: "same-origin" }).then(function (response) {
      if (!response.ok || /text\/html/i.test(response.headers.get("content-type") || "")) return false;
      return response.arrayBuffer().then(function () { arrived[url] = true; return true; });
    }).catch(function () { return false; });
  }

  function look() {
    looks += 1;
    // The page itself afresh: a newer release names other files, and the ones this page asked for go.
    fetch(location.href.split("#")[0], { cache: "no-store", credentials: "same-origin" }).then(function (response) {
      return response.ok ? response.text() : "";
    }).then(function (html) {
      var files = filesIn(html);
      if (!files.length) return false;
      // the same release: a file it loads later on counts too
      var own = ownFiles();
      var same = files.every(function (file) { return own.indexOf(file) !== -1; });
      if (same) failed.forEach(function (file) { addFile(files, file); });
      return Promise.all(files.map(fetchFile)).then(function (all) {
        return all.every(function (there) { return there; });
      });
    }).catch(function () { return false; }).then(function (ready) {
      if (ready) { reload(); return; }
      if (Date.now() - startedAt > GIVE_UP_MS) { gaveUp(); return; }
      setTimeout(look, looks < 30 ? 2000 : 10000); // every 2 s for the first minute
    });
  }

  function reload() {
    var saved = reloads();
    setTimeout(function () {
      try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), count: saved.count + 1 })); } catch (e) { return; }
      location.reload();
    }, waitBeforeReload(saved));
  }
  function gaveUp() {
    done = true;
    if (notice || stylesMissing()) say("K couldn't load", "Check your connection, then reload this page.");
  }

  function repair(force) {
    if (running || (!force && !stylesMissing()) || typeof fetch !== "function" || typeof Promise !== "function") return;
    // Not a built page (the dev server): nothing here can be missing this way.
    if (!ownFiles().length) return;
    var saved;
    // with no way to count reloads there are none
    try { saved = reloads(); sessionStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { return; }
    running = true;
    startedAt = Date.now();
    // Only over a page that never came up, never over K in use.
    if (stylesMissing() || document.readyState !== "complete") sayUpdating();
    if (saved.count >= MAX_RELOADS) { gaveUp(); return; }
    var clear = (window.caches && caches.keys)
      ? caches.keys().then(function (names) { return Promise.all(names.map(function (name) { return caches.delete(name); })); })
      : Promise.resolve();
    clear.catch(function () {}).then(look);
  }

  window.addEventListener("load", function () {
    setTimeout(function () {
      // a stylesheet that failed before there was a body to say it in
      if (running && !done && !notice && stylesMissing()) sayUpdating();
      repair(false);
    }, 0);
  });
  // a built file that failed: resource errors don't bubble, so they're caught on the way down
  window.addEventListener("error", function (event) {
    var node = event && event.target;
    if (!node || (node.tagName !== "SCRIPT" && node.tagName !== "LINK")) return;
    var file = builtFile(node.src || node.href || "");
    if (!file) return;
    failed.push(file);
    setTimeout(function () { repair(true); }, 0);
  }, true);
})();
