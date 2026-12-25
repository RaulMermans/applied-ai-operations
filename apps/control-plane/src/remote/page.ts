/** The confirmation page. It is static: case data arrives only after the token was checked, and is always rendered as text. */
export const REMOTE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export const REMOTE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>AAO approval</title>
<link rel="stylesheet" href="/approve.css">
</head>
<body>
<main>
<h1 id="title">Checking the link…</h1>
<div id="case" hidden>
<table><tbody id="change"></tbody></table>
<h2>Case brief</h2>
<pre id="summary"></pre>
<details><summary>Raw payload</summary><pre id="payload"></pre></details>
<label for="reason" id="reason-label">Reason</label>
<textarea id="reason" rows="3" maxlength="1000"></textarea>
<button id="confirm" type="button"></button>
</div>
<p id="message" role="status"></p>
</main>
<script src="/approve.js"></script>
</body>
</html>
`;

export const REMOTE_CSS = `body{margin:0;background:#f6f7f8;color:#16191d;font:16px/1.5 system-ui,sans-serif}
main{max-width:42rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{font-size:1.4rem}h2{font-size:1rem}
table{width:100%;border-collapse:collapse}th,td{text-align:left;vertical-align:top;padding:.4rem .5rem .4rem 0;border-bottom:1px solid #d9dde2;overflow-wrap:anywhere}td{white-space:pre-wrap}th{width:8rem;font-weight:600}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#fff;border:1px solid #d9dde2;border-radius:6px;padding:.75rem;font:.85rem/1.5 ui-monospace,monospace}
label{display:block;margin-top:1rem;font-weight:600}
textarea{box-sizing:border-box;width:100%;padding:.5rem;border:1px solid #8a939e;border-radius:6px;font:inherit}
button{margin-top:1rem;min-height:44px;padding:0 1.25rem;border:0;border-radius:6px;background:#16191d;color:#fff;font:inherit;font-weight:600}
button:disabled{opacity:.55}
@media (prefers-color-scheme:dark){body{background:#14171a;color:#e8eaed}pre,textarea{background:#1c2024;color:inherit;border-color:#3a4149}th,td{border-color:#3a4149}button{background:#e8eaed;color:#14171a}}
`;

export const REMOTE_JS = `"use strict";
(function () {
  // Only hosted mode asks for a sign-in. The token then waits in this tab, where it proves nothing without the reviewer's session.
  var WAITING = "aao.approval.link";
  var token = location.hash.slice(1), returned = false;
  if (!token) { token = sessionStorage.getItem(WAITING) || ""; returned = Boolean(token); }
  sessionStorage.removeItem(WAITING);
  history.replaceState(null, "", location.pathname);
  var el = function (id) { return document.getElementById(id); };
  var show = function (value) { return typeof value === "string" ? value : JSON.stringify(value); };
  // A single choice reads best as "now" and "proposed". Lists and text get one row per field.
  var list = function (value) { return Array.isArray(value) ? value.map(show).join(", ") || "(none)" : show(value); };
  function changes(change) {
    var fields = change.fields || [];
    if (fields.length < 2 && !fields.some(function (field) { return field.type !== "choice"; })) return [["Now", show(change.before)], ["Proposed", show(change.after)]];
    return fields.map(function (field) {
      var now = field.current === undefined || field.current === null ? "" : "Now: " + list(field.current) + "\\nProposed: ";
      return [field.path.split(".").pop(), now + list(field.proposed)];
    });
  }
  function post(path, body) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(function (response) {
      return response.json().then(function (data) {
        if (response.status === 401 && data.error && data.error.code === "AUTH_REQUIRED" && !returned) {
          sessionStorage.setItem(WAITING, token);
          location.assign("/auth/login?returnTo=%2Fapprove");
          return new Promise(function () {});
        }
        if (!response.ok) throw new Error(data.error && data.error.message || "The request failed.");
        return data;
      });
    });
  }
  function stop(message) { el("title").textContent = "Nothing was decided"; el("case").hidden = true; el("message").textContent = message; }
  if (!token) { stop("This page needs the full link from the approval message."); return; }
  post("/api/v1/remote/preview", { token: token }).then(function (data) {
    var approve = data.action === "approve";
    el("title").textContent = approve ? "Approve this change?" : "Reject this change?";
    [["Action", data.change.operation], ["Target", data.change.target.system + " " + data.change.target.resourceType + "/" + data.change.target.resourceId]].concat(changes(data.change), [["Requested by", data.requestedBy], ["Deciding as", data.reviewerId], ["Link expires", data.expiresAt]]).forEach(function (row) {
      var tr = document.createElement("tr"), th = document.createElement("th"), td = document.createElement("td");
      th.textContent = row[0]; td.textContent = row[1]; tr.append(th, td); el("change").append(tr);
    });
    el("summary").textContent = data.summary;
    el("payload").textContent = JSON.stringify(data.payload, null, 2);
    el("reason-label").textContent = approve ? "Reason (optional)" : "Reason (required)";
    var button = el("confirm");
    button.textContent = approve ? "Approve change" : "Reject change";
    var ready = function () { button.disabled = !approve && !el("reason").value.trim(); };
    el("reason").addEventListener("input", ready);
    ready();
    button.addEventListener("click", function () {
      button.disabled = true;
      var reason = el("reason").value.trim();
      post("/api/v1/remote/decision", reason ? { token: token, reason: reason } : { token: token }).then(function (result) {
        el("title").textContent = result.status === "approved" ? "Approved" : "Rejected";
        el("case").hidden = true;
        el("message").textContent = result.message || "Your decision is recorded. You can close this page.";
      }, function (error) { stop(error.message); });
    });
    el("case").hidden = false;
  }, function (error) { stop(error.message); });
})();
`;
