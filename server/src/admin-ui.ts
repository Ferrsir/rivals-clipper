/** Staff console script, served as /admin/app.js. Plain DOM + textContent only (no innerHTML), no dependencies. */
export const ADMIN_JS = String.raw`(function () {
  'use strict';
  var app = document.getElementById('app'), who = document.getElementById('who');
  var tab = 'overview';
  function el(tag, props) {
    var n = document.createElement(tag);
    props = props || {};
    for (var k in props) { if (k === 'text') n.textContent = props[k]; else if (k === 'class') n.className = props[k]; else if (k.slice(0, 2) === 'on') n[k] = props[k]; else n.setAttribute(k, props[k]); }
    for (var i = 2; i < arguments.length; i++) if (arguments[i] != null) n.append(...[].concat(arguments[i]));
    return n;
  }
  function api(method, path, body) {
    return fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'x-sixstack-admin': '1' }, body !== undefined ? { 'content-type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function (r) { return r.text().then(function (t) { var j = {}; try { j = t ? JSON.parse(t) : {}; } catch (e) {} if (!r.ok) { var err = new Error(j.message || ('Error ' + r.status)); err.status = r.status; throw err; } return j; }); });
  }
  var msg = el('p', { id: 'msg', role: 'status', 'aria-live': 'polite' });
  function say(t, bad) { msg.textContent = t || ''; msg.style.color = bad ? '#f87171' : '#4ade80'; }
  function act(label, fn, danger) { return el('button', { text: label, class: danger ? 'danger' : '', onclick: function () { fn().then(function () { say('Done.'); show(tab); }).catch(function (e) { say(e.message, true); }); } }); }
  function reason(label) { var r = window.prompt ? window.prompt(label) : null; return r && r.trim() ? r.trim() : null; }
  function table(heads, rows) {
    var t = el('table'), h = el('tr');
    heads.forEach(function (x) { h.append(el('th', { text: x })); });
    t.append(h);
    rows.forEach(function (r) { var tr = el('tr'); r.forEach(function (c) { tr.append(el('td', {}, typeof c === 'object' && c ? c : document.createTextNode(c == null ? '' : String(c)))); }); t.append(tr); });
    return el('div', { class: 'tw' }, t);
  }
  function mb(b) { return (b / 1048576).toFixed(1) + ' MB'; }
  function when(t) { return t ? new Date(t).toISOString().replace('T', ' ').slice(0, 16) : ''; }
  function actions() { var d = el('div', { class: 'act' }); for (var i = 0; i < arguments.length; i++) if (arguments[i] != null) d.append(arguments[i]); return d; }
  function link(id, text) { return el('a', { href: '/c/' + encodeURIComponent(id), text: text || id, target: '_blank', rel: 'noopener' }); }

  var views = {
    overview: function () {
      return api('GET', '/v1/admin/overview').then(function (o) {
        var box = el('div');
        [['Accounts', o.accounts], ['Clips', o.clips], ['Limited clips', o.limitedClips], ['Open reports', o.openReports], ['Comments', o.comments], ['Votes (24 h)', o.votesToday], ['Suspended', o.suspended], ['Pending deletion', o.pendingDeletion]]
          .forEach(function (s) { box.append(el('span', { class: 'stat' }, el('b', { text: String(s[1]) }), document.createTextNode(s[0]))); });
        box.append(el('p', { text: 'Storage: ' + mb(o.storage.usedBytes) + ' of ' + mb(o.storage.totalBytes) + ' (per user ' + mb(o.storage.perUserBytes) + ').' }));
        box.append(el('h2', { text: 'Vote-velocity alerts' }));
        box.append(o.velocityFlags.length ? table(['Clip', 'Votes 24 h', 'Votes from accounts created within an hour'], o.velocityFlags.map(function (f) { return [link(f.clipId), f.votes24h, f.newAccountCluster]; })) : el('p', { text: 'None.' }));
        return box;
      });
    },
    reports: function () {
      return api('GET', '/v1/admin/reports').then(function (d) {
        if (!d.reports.length) return el('p', { text: 'No open reports.' });
        return table(['When', 'Target', 'Reason', 'By', 'Actions'], d.reports.map(function (r) {
          var t = r.target, what;
          if (r.target_type === 'clip') what = el('span', {}, link(r.target_id, t.title || r.target_id), document.createTextNode(' by ' + (t.owner || '?') + ' [' + (t.moderation || 'gone') + ']'));
          else if (r.target_type === 'comment') what = el('span', { text: 'Comment by ' + (t.author || '?') + ': ' + (t.body || '(deleted)') });
          else what = el('span', { text: 'Account ' + (t.owner || r.target_id) });
          var a = actions(
            act('Dismiss', function () { return api('POST', '/v1/admin/reports/' + r.id + '/resolve', { state: 'dismissed' }); }),
            r.target_type === 'clip' ? act('Remove clip', function () { var x = reason('Reason shown to the uploader:'); if (!x) return Promise.reject(new Error('Cancelled')); return api('POST', '/v1/admin/clips/' + r.target_id + '/remove', { reason: x }).then(function () { return api('POST', '/v1/admin/reports/' + r.id + '/resolve', { state: 'actioned' }); }); }, true) : null,
            r.target_type === 'comment' ? act('Remove comment', function () { return api('POST', '/v1/admin/comments/' + r.target_id + '/remove', { reason: r.reason }).then(function () { return api('POST', '/v1/admin/reports/' + r.id + '/resolve', { state: 'actioned' }); }); }, true) : null,
            (t.ownerId || t.authorId) ? act('Suspend ' + (t.owner || t.author), function () { var x = reason('Suspension reason:'); if (!x) return Promise.reject(new Error('Cancelled')); return api('POST', '/v1/admin/accounts/' + (t.ownerId || t.authorId) + '/suspend', { reason: x }); }, true) : null);
          return [when(r.created_at), what, r.reason + (r.note ? ': ' + r.note : ''), r.reporter, a];
        }));
      });
    },
    clips: function () {
      var f = el('select', { 'aria-label': 'Filter' }); [['recent', 'Recent'], ['limited', 'Limited'], ['removed', 'Removed']].forEach(function (o) { f.append(el('option', { value: o[0], text: o[1] })); });
      var s = el('input', { type: 'search', placeholder: 'Title or clip id', 'aria-label': 'Search clips' });
      var out = el('div');
      function load() { api('GET', '/v1/admin/clips?filter=' + f.value + '&q=' + encodeURIComponent(s.value)).then(function (d) {
        out.replaceChildren(d.clips.length ? table(['Clip', 'Owner', 'State', 'Reports', 'Actions'], d.clips.map(function (c) {
          return [c.moderation === 'removed' ? c.title : link(c.id, c.title), c.owner, c.visibility + ' / ' + c.moderation + (c.moderation_reason ? ' (' + c.moderation_reason + ')' : '') + (c.cotd_blocked ? ' / no COTD' : ''), c.reports, c.moderation === 'removed' ? '' : actions(
            c.moderation === 'limited' ? act('Approve', function () { return api('POST', '/v1/admin/clips/' + c.id + '/approve'); }) : act('Limit', function () { var x = reason('Reason:'); if (!x) return Promise.reject(new Error('Cancelled')); return api('POST', '/v1/admin/clips/' + c.id + '/limit', { reason: x }); }),
            act('Remove', function () { var x = reason('Reason shown to the uploader:'); if (!x) return Promise.reject(new Error('Cancelled')); return api('POST', '/v1/admin/clips/' + c.id + '/remove', { reason: x }); }, true),
            act(c.cotd_blocked ? 'Allow COTD' : 'Disqualify COTD', function () { return api('POST', '/v1/admin/clips/' + c.id + '/disqualify', { on: !c.cotd_blocked }); }),
            act('Void votes', function () { return api('POST', '/v1/admin/votes/void', { clipId: c.id }); }),
            act('Staff pick today', function () { return api('POST', '/v1/admin/cotd', { day: new Date().toISOString().slice(0, 10), clipId: c.id }); }))];
        })) : el('p', { text: 'No clips.' }));
      }).catch(function (e) { say(e.message, true); }); }
      f.onchange = load; s.onchange = load;
      load();
      return Promise.resolve(el('div', {}, el('div', { class: 'act' }, f, s), out));
    },
    accounts: function () {
      var s = el('input', { type: 'search', placeholder: 'Display name or id', 'aria-label': 'Search accounts' });
      var out = el('div');
      function load() { api('GET', '/v1/admin/accounts?q=' + encodeURIComponent(s.value)).then(function (d) {
        out.replaceChildren(table(['Name', 'Provider', 'Status', 'Clips', 'Joined', 'Actions'], d.accounts.map(function (a) {
          return [a.display_name, a.provider, a.status + (a.delete_after ? ' (deletes ' + when(a.delete_after) + ')' : '') + (a.role === 'staff' ? ' / staff' : ''), a.clips, when(a.created_at),
            a.status === 'suspended' ? act('Restore', function () { return api('POST', '/v1/admin/accounts/' + a.id + '/restore'); }) : (a.role !== 'staff' && a.status === 'active' ? act('Suspend', function () { var x = reason('Suspension reason:'); if (!x) return Promise.reject(new Error('Cancelled')); return api('POST', '/v1/admin/accounts/' + a.id + '/suspend', { reason: x }); }, true) : '')];
        })));
      }).catch(function (e) { say(e.message, true); }); }
      s.onchange = load; load();
      return Promise.resolve(el('div', {}, el('div', { class: 'act' }, s), out));
    },
    cotd: function () {
      return api('GET', '/v1/admin/cotd').then(function (d) {
        var day = el('input', { type: 'date', value: d.day, 'aria-label': 'Day' }), id = el('input', { type: 'text', placeholder: 'Clip id', 'aria-label': 'Clip id' });
        var box = el('div');
        box.append(el('p', { text: 'Today (' + d.day + '): ' + (d.staff ? 'staff pick "' + d.staff.clip.title + '"' : 'no staff pick') + '. Community totals stay hidden until the day closes.' }));
        box.append(el('div', { class: 'act' }, day, id,
          act('Set staff pick', function () { return api('POST', '/v1/admin/cotd', { day: day.value, clipId: id.value.trim() }); }),
          act('Clear staff pick', function () { return api('POST', '/v1/admin/cotd', { day: day.value, clipId: null }); }),
          act('Recompute community winner', function () { return api('POST', '/v1/admin/cotd/' + day.value + '/recompute'); })));
        return api('GET', '/v1/cotd/archive').then(function (a) {
          box.append(el('h2', { text: 'Archive' }));
          box.append(a.days.length ? table(['Day', 'Featured', 'Source'], a.days.map(function (x) { return [x.day, link(x.featured.id, x.featured.title), x.source + (x.community ? ' (community score ' + x.community.score + ', ' + x.community.voters + ' voters)' : '')]; })) : el('p', { text: 'No past days yet.' }));
          return box;
        });
      });
    },
    audit: function () {
      return api('GET', '/v1/admin/audit').then(function (d) { return table(['When', 'Who', 'Action', 'Target', 'Reason'], d.actions.map(function (a) { return [when(a.at), a.actor, a.action, a.target_type + ' ' + a.target_id, a.reason || '']; })); });
    }
  };
  var names = { overview: 'Overview', reports: 'Reports', clips: 'Clips', accounts: 'Accounts', cotd: 'Clip of the Day', audit: 'Audit log' };
  function show(t) {
    tab = t;
    var bar = el('div', { class: 'tabs', role: 'toolbar', 'aria-label': 'Sections' });
    Object.keys(names).forEach(function (k) { bar.append(el('button', { text: names[k], 'aria-pressed': String(k === t), onclick: function () { say(''); show(k); } })); });
    app.replaceChildren(el('h1', { text: 'Staff console' }), bar, msg);
    views[t]().then(function (node) { app.append(node); }).catch(function (e) { say(e.message, true); });
  }
  function signedOut(providers) {
    app.replaceChildren(el('div', { class: 'box' }, el('h1', { text: 'Staff console' }), el('p', { text: 'Use a staff account invited to this beta.' }),
      el('div', { class: 'act' }, providers.map(function (p) { return el('a', { class: 'btn', href: '/admin/login?provider=' + encodeURIComponent(p), text: 'Continue with ' + p.charAt(0).toUpperCase() + p.slice(1) }); }))));
  }
  api('GET', '/v1/admin/me').then(function (me) {
    who.replaceChildren(el('span', { text: me.displayName || 'Staff' }), el('button', { class: 'btn', text: 'Sign out', onclick: function () { api('POST', '/admin/logout').then(function () { location.reload(); }); } }));
    show('overview');
  }).catch(function (e) {
    if (e.status === 403) { app.replaceChildren(el('div', { class: 'box error' }, el('h1', { text: 'Not allowed' }), el('p', { text: 'This account is not a SixStack administrator.' }))); return; }
    fetch('/v1/providers').then(function (r) { return r.json(); }).then(function (p) { signedOut(p.providers || []); }).catch(function () { signedOut([]); });
  });
})();
`;
