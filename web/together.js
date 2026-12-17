// ---------- Together: edit one house with friends, browser to browser ----------
// One of you hosts the house you have open and sends the others an invite link; whoever opens it gets the same house
// and from then on every change on either side shows on the other: items placed, moved, turned, dyed, deleted, their
// wallpaper and effect switch, and the house itself (style, size, fixtures). Walking, you see each other's character
// run around with a name over its head; editing, the name floats where the other's view is, and a line in their
// colour with their name shows what they have selected. The host opening another house takes everyone there.
//
// No server of ours: the browsers talk directly (WebRTC). To find each other they swap a short "how to reach me" note,
// through PeerJS's free public server, or, if that's down or blocked, as codes you copy and paste to each other.
// Only those notes go through it; the house and the edits go straight from browser to browser, or, where a network
// doesn't allow that, encrypted through PeerJS's relays (TURN).
//
// How the edits travel. Every item has an id everyone agrees on (the host numbers the save's items in order and sends
// the numbers with it; new items get the placer's own prefix). A few times a second each side compares every item with
// what it last sent or received, and sends what changed: the parts of the item that changed (its place, a dye, an
// effect, a wallpaper), or that it's gone. Everyone is connected to the host, and the host puts the changes in order:
// it applies each as it comes, then sends the item as it now is to everyone, its sender too. So all screens end up the
// same, and two people changing different parts of one item (one moves it, one dyes it) both keep their change. A guest
// waits for the host's answer to their own change before taking others' changes to that item: the host has put theirs
// last. Each keeps their own undo, which undoes only their own edits. Each house the host shares has its own number
// (gen): a change still on its way from the house before is dropped, not put into the next one. Items whose model one
// side doesn't have (a different game version) are kept in that side's save all the same, and their changes too.
// A guest whose connection drops (not one who was left) tries to get back in for a minute, and gets the house again.

const PEERJS = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
const STUN = [{urls: 'stun:stun.l.google.com:19302'}];
// The host's colour first; each guest gets the first one nobody here has (from the host, so it's the same on every screen).
const COLORS = ['#d0a04c', '#3fa7ff', '#ff6fb1', '#7bd88f', '#c792ea', '#ff8a5c', '#5fd7d7', '#e8e36a'];
const CHUNK = 48000;  // characters per data channel message (they're capped somewhere above 64 KB)
const TICK = 120;     // ms between looks for changes
const POSE_EVERY = 66;  // ms between sends of where you are, walking or flying (while it changes)
const BEHIND = 110;   // ms a friend's character is shown behind their last word: always two to move between, so it runs smoothly
const RETRY_FOR = 60000, RETRY_EVERY = 3000;  // a dropped guest trying to get back in: for how long, how often
const ANSWER_WAIT = 6000;  // ms a guest waits for the host's answer to their change before taking others' changes again
// Every connection says something at least this often; one quiet for SILENT has gone (a tab closed, a computer asleep:
// the browser itself may take minutes to tell).
const HEARTBEAT = 2000, SILENT = 30000;

/** JSON with every object's keys in order: the same item reads the same, whatever order its keys were written in. */
const canon = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(j => [j, x[j]])) : x);
const same = (a, b) => canon(a) === canon(b);

export function createTogether(api) {
  const {THREE, $} = api;
  const me = {id: Math.random().toString(36).slice(2, 8), name: localStorage.getItem('togetherName') || '', color: null};
  const s = {
    role: null,       // 'host' | 'guest' | null
    session: 0,       // counted up by leave(): a step still waiting when you left doesn't carry on into the next session
    peer: null,       // PeerJS
    room: null,       // the host's invite code
    joined: null,     // the invite code a guest joined with (null: codes by hand, which can't be tried again alone)
    links: [],        // open connections (a guest has one: the host)
    synced: false,    // the house is shared (host: from the start; guest: once the host's house is open here)
    save: null,       // the save that is shared (another one opened here: shared instead, or for a guest, left)
    gen: 0,           // the shared house's number (see the top)
    known: new Map(), // item id -> {sig, st}: what everyone else has of it, as last sent or received
    house: null,      // the house's settings, as last sent or received
    uid: new WeakMap(),  // save entry -> item id
    byUid: new Map(),    // item id -> object
    ghosts: new Map(),   // item id -> {entry, list, parent}: an entry with no model here (see the top)
    gone: new Set(),     // item ids deleted: a change to one still on its way doesn't bring it back
    pending: new Map(),  // a guest's changes the host hasn't answered yet: item id (or 'house') -> {q, at, msg}
    lastQ: new Map(),    // a guest: the number of the latest change sent to each (its answer counts, even after the wait)
    listOwner: new WeakMap(),  // an attachments list -> the entry it's in (what an item stands on, with a model or not)
    doneQ: new Map(),    // the host: the latest change taken from each guest (by their id)
    redo: null,          // a guest back after a drop: what's to be sent again once the house is open (see opened)
    seq: 0,
    held: new Set(),     // item ids you were dragging at the last look: let go, they're sent as they are
    next: 0,
    queue: Promise.resolve(),  // the house's messages, one at a time (a new item's model loads before the next)
    people: new Map(),   // person id -> {name, color, host, hello, link, avatar, next, minion, mark, selLabel, sel, pose, track}
    timer: 0, poseTimer: 0, sentSel: undefined, sentPose: '', poseAt: 0,
    failed: '',       // a guest's join that didn't work: why (the panel offers to try again)
    lost: 0,          // a dropped guest: trying to get back in until then (ms)
    retry: 0, backoff: 1000,
    warn: '',         // a lasting note (a different game version), kept under the status
    opened: null,     // joinAtStart's answer
    dropped: new Set(),  // the host: people whose connection dropped (back, they're 'back', not 'joined')
    had: false,       // a guest: the host's house was opened here (from then on it's theirs to keep, or to get back into)
    lostHouse: '',    // a dropped guest: whose house it was ("Alice's house"), for the messages after
    warnFrom: null,   // whose game version the warning is about
    lastNote: null,   // the last notice under the Together button: {msg, bad, at}
    naming: false,    // you're still being asked for your name (the loading screen): the others hear of you as "joining" till then
    asked: false,     // you've been asked for it (not again)
    waitName: null,   // an invite waiting for your name in the panel (checkInvite): Enter there joins it
  };

  // ---------- the panel ----------
  const panel = $('together');
  const show = open => { panel.hidden = !open; $('togBtn').classList.toggle('on', open); if (open) { api.closeSettings(); render(); $('togNote').hidden = true; } };
  $('togBtn').onclick = e => { e.currentTarget.blur(); show(panel.hidden); };
  addEventListener('pointerdown', e => { if (!panel.hidden && !panel.contains(e.target) && !$('togBtn').contains(e.target) && !$('togNote').contains(e.target)) show(false); }, true);
  addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) { show(false); e.stopImmediatePropagation(); } }, true);
  $('togName').value = me.name;
  $('togName').oninput = e => { me.name = e.target.value.trim().slice(0, 24); localStorage.setItem('togetherName', me.name); render(); };
  $('togName').onchange = () => broadcast({t: 'hello', ...hello()});
  /** The panel's status line; `note`: also a short notice under the Together button, while the panel is closed. */
  function status(msg, bad = false, note = false) {
    $('togStat').textContent = msg; $('togStat').classList.toggle('text-danger', bad);
    if (note && msg) s.lastNote = {msg, bad, at: performance.now()};
    if (note && msg && panel.hidden) {
      const n = $('togNote'); n.textContent = msg; n.classList.toggle('bad', bad); n.hidden = false;
      clearTimeout(n.timer); n.timer = setTimeout(() => { n.hidden = true; }, bad ? 10000 : 5000);
    }
  }
  $('togNote').onclick = () => show(true);
  /** The last notice, again (said behind the loading screen, its time ran out unseen). */
  function noteAgain() {
    const l = s.lastNote;
    if (l && $('togStat').textContent === l.msg) { s.lastNote = null; status(l.msg, l.bad, true); }
  }

  /** The friend's house closed while you were in it: said in a card that stays until you close it (a notice of a few
   *  seconds under the button went unseen), with what you can do now. */
  function houseClosed(title, why) {
    $('togEndTitle').textContent = title;
    $('togEndText').textContent = `${why}You're on your own now, in ${api.saved ? 'your saved copy of the house' : 'your own copy of the house'}: what you change here no longer reaches anyone.`
      + (api.saved ? '' : " The copy isn't saved yet.");
    const away = api.awayName();
    $('togEndSave').hidden = api.saved; $('togEndBack').hidden = !away; $('togEndBackName').textContent = away || '';
    $('togEnd').hidden = false; $('togNote').hidden = true;
  }
  $('togEndOk').onclick = () => { $('togEnd').hidden = true; };
  $('togEndSave').onclick = e => { e.currentTarget.blur(); api.saveCopy(); };
  $('togEndBack').onclick = async e => { e.currentTarget.blur(); await api.goBack(); render(); };

  /** Your name as given on the loading screen. */
  function setName(name) {
    me.name = name.trim().slice(0, 24); localStorage.setItem('togetherName', me.name); $('togName').value = me.name;
    s.naming = false; s.asked = true; broadcast({t: 'hello', ...hello()}); render();
  }
  $('togName').onkeydown = e => {  // an invite waiting for your name (checkInvite)
    if (e.key !== 'Enter' || s.role || !s.waitName || $('togJoinCode').value.trim() !== s.waitName) return;
    e.currentTarget.blur(); $('togJoinBtn').click();
  };

  const nameOf = p => p.name || (p.host ? 'Host' : 'Guest');
  const myName = () => me.name || (s.role === 'host' ? 'Host' : 'Guest');
  const hostOf = () => [...s.people.values()].find(p => p.host);
  /** "Alice's house", or "the host's house" without a name. */
  const hostHouse = () => { const h = hostOf(); return h?.name ? `${h.name}'s house` : s.lostHouse || "the host's house"; };  // (dropped: the name kept)
  const inviteLink = room => location.origin + location.pathname + '#join=' + room;

  function render() {
    const on = !!s.role, host = s.role === 'host';
    if (on) { $('togEnd').hidden = true; s.waitName = null; }  // in one again
    // The Together button, panel closed or not: lit while you're in a session, with how many are in it.
    const btn = $('togBtn'), live = host || (on && (s.synced || !!s.lost));
    btn.classList.toggle('live', live); btn.classList.toggle('lost', !!s.lost);
    btn.querySelector('.cnt').textContent = live ? String(s.people.size + 1) : '';
    btn.title = live ? `Together: ${s.people.size + 1} in the house${s.lost ? ' (reconnecting)' : ''}` : 'Together: edit this house with friends, each in their own browser';
    $('togIdle').hidden = on; $('togOn').hidden = !on;
    $('togWarn').textContent = s.warn; $('togWarn').hidden = !s.warn;
    const away = api.awayName();
    $('togBack').hidden = on || !away; $('togBackName').textContent = away || '';
    if (!on) { $('togManualBox').hidden = true; return; }
    $('togInviteRow').hidden = !host || !s.room;
    $('togLink').value = s.room ? inviteLink(s.room) : '';
    $('togManualBtn').hidden = !host;
    if (s.role === 'guest' && s.synced) $('togManualBox').hidden = true;  // (in: the code is done with)
    $('togRetry').hidden = !(s.role === 'guest' && s.failed && s.joined);
    $('togLeave').textContent = host ? 'Stop sharing' : s.synced || s.lost ? 'Leave' : 'Cancel';
    $('togHereRow').hidden = !host && !s.synced;
    const list = $('togPeople'); list.textContent = '';
    const row = (name, color, note, p) => {
      const d = document.createElement('div'); d.className = 'tog-person';
      d.innerHTML = '<span class="dot"></span><span class="nm"></span><span class="note"></span>';
      d.querySelector('.dot').style.background = color;
      d.querySelector('.nm').textContent = name; d.querySelector('.note').textContent = note || '';
      if (p) {
        const b = document.createElement('button'); b.className = 'btn btn-tool btn-sm go'; b.disabled = !p.pose;
        b.title = p.pose ? `Go to ${nameOf(p)}: ${p.pose.f ? 'beside their character' : 'to where they are looking from'}` : `${nameOf(p)} hasn't said where they are yet`;
        b.innerHTML = '<i class="fa-solid fa-location-arrow"></i>'; b.onclick = () => goTo(p); d.append(b);
      }
      list.append(d);
    };
    row(myName() + ' (you)', me.color || (host ? COLORS[0] : 'var(--bs-secondary-color)'), host ? 'host' : '');
    for (const p of s.people.values()) row(nameOf(p), p.color, p.host ? 'host' : p.hello?.naming ? 'joining' : p.pose?.f ? 'walking' : '', p);
  }

  $('togHost').onclick = () => host();
  $('togCopy').onclick = async () => { try { await navigator.clipboard.writeText($('togLink').value); status('Invite link copied. Send it to your friend.'); } catch { $('togLink').select(); } };
  $('togLeave').onclick = () => {
    if (s.role === 'host' && s.people.size && !confirm(`Stop sharing? ${[...s.people.values()].map(nameOf).join(', ')} will leave your house (they keep a copy of the house as it is now).`)) return;
    leave(s.role === 'host' ? 'You stopped sharing your house.' : s.synced || s.lost ? `You left ${hostHouse()}.` : '');
  };
  $('togRetry').onclick = () => { const room = s.joined; leave(); join(room); };
  $('togJoinBtn').onclick = () => { const v = $('togJoinCode').value.trim(); return v.startsWith('PP') ? manualGuest() : join(v); };
  $('togManualBtn').onclick = () => manualHost();
  $('togBackBtn').onclick = async () => { show(false); await api.goBack(); render(); };

  // ---------- connections: PeerJS, or codes pasted by hand ----------
  let peerLib = null;
  function loadPeer() {
    return peerLib ??= new Promise((res, rej) => {
      if (window.Peer) return res(window.Peer);
      const el = document.createElement('script'); el.src = PEERJS;
      el.onload = () => res(window.Peer);
      el.onerror = () => { peerLib = null; el.remove(); rej(new Error("couldn't load the connection library (offline?)")); };
      document.head.append(el);
    });
  }
  /** The ways to reach each other: PeerJS's, its relays (TURN) included, for codes too; only STUN without it. */
  async function iceServers() {
    try { await loadPeer(); } catch {}
    return window.peerjs?.util?.defaultConfig?.iceServers || STUN;
  }
  /** A connection both kinds share: send(object), and onMessage / onClose. Long messages are cut into pieces. */
  function wrap(sendRaw, close) {
    const L = {sendRaw, close, onMessage: null, onClose: null, parts: new Map(), closed: false, left: false};
    L.send = obj => {
      if (L.closed) return;
      const text = JSON.stringify(obj);
      try {
        if (text.length <= CHUNK) return sendRaw(text);
        const id = Math.random().toString(36).slice(2), n = Math.ceil(text.length / CHUNK);
        for (let i = 0; i < n; i++) sendRaw(JSON.stringify({t: 'part', id, i, n, d: text.slice(i * CHUNK, (i + 1) * CHUNK)}));
      } catch (e) { console.warn('Together: send', e); }  // closing meanwhile: its close comes next
    };
    L.receive = text => {
      if (L.closed) return;
      L.heard = performance.now();  // (each piece of a long message too: a big house over a slow relay is still coming)
      let m; try { m = JSON.parse(text); } catch { return; }
      if (m.t === 'part') {
        const got = L.parts.get(m.id) || {n: 0, d: []};
        if (got.d[m.i] === undefined) { got.d[m.i] = m.d; got.n++; }
        L.parts.set(m.id, got);
        if (got.n < m.n) return;
        L.parts.delete(m.id); try { m = JSON.parse(got.d.join('')); } catch { return; }
      }
      L.onMessage?.(m);
    };
    L.ended = () => { if (L.closed) return; L.closed = true; try { close(); } catch {} L.onClose?.(); };
    return L;
  }
  const fromPeerConn = c => { const L = wrap(t => c.send(t), () => c.close()); c.on('data', d => L.receive(d)); c.on('close', L.ended); c.on('error', L.ended); return L; };
  const fromChannel = (ch, pc) => {
    const L = wrap(t => ch.send(t), () => { ch.onmessage = null; pc.close(); });
    ch.onmessage = e => L.receive(e.data); ch.onclose = L.ended;
    // 'disconnected' passes by itself after a short drop: only a failed or closed connection ends it.
    pc.addEventListener('connectionstatechange', () => { if (['failed', 'closed'].includes(pc.connectionState)) L.ended(); });
    return L;
  };
  /** The connection server's errors, in words (PeerJS's error types). */
  const serverError = e => ({network: "the server can't be reached (offline, or a firewall)", 'server-error': 'the server is having trouble',
    'socket-error': 'the connection to the server broke', 'socket-closed': 'the connection to the server closed', 'unavailable-id': 'that invite code is taken',
    'browser-incompatible': "this browser can't connect directly", 'ssl-unavailable': "the server isn't available securely"})[e.type] || e.message || e.type;

  async function host() {
    if (s.role) return;  // (in a session already)
    if (!api.cur.save) return status('Open or start a house first: you share the house you have open.', true);
    if (!api.game) return status('Choose your game folder first.', true);
    s.role = 'host'; me.color = COLORS[0]; s.gen++; s.synced = true; startSharing(); render();
    status('Connecting…');
    const session = s.session;
    try {
      const Peer = await loadPeer();
      if (s.session !== session) return;  // stopped meanwhile
      const room = Math.random().toString(36).slice(2, 10), peer = s.peer = new Peer('plotplanner-' + room);
      const mine = () => s.peer === peer && s.session === session && !peer.destroyed;
      peer.on('open', () => {
        if (!mine()) return;
        s.backoff = 1000;
        if (s.room !== room) { s.room = room; render(); status('Ready. Copy the invite link and send it to your friend.'); }
        else if (!s.people.size) status('Ready. Copy the invite link and send it to your friend.');
      });
      peer.on('connection', c => c.on('open', () => { if (mine()) addLink(fromPeerConn(c)); else c.close(); }));
      peer.on('error', e => {
        if (!mine()) return;
        // With friends here it's only new invites that can't get through: the session goes on.
        if (s.people.size) status(`New invites may not get through right now (the connection server: ${serverError(e)}). Everyone here stays connected.`);
        else status(`The connection server: ${serverError(e)}. You can still connect with codes instead.`, true);
      });
      // Its server connection lost (a network change, a sleep): back, after a wait that grows while it keeps failing.
      peer.on('disconnected', () => {
        if (!mine()) return;
        setTimeout(() => { if (mine() && peer.disconnected) peer.reconnect(); }, s.backoff);
        s.backoff = Math.min(s.backoff * 2, 30000);
      });
    } catch (e) { if (s.session === session) status(`Couldn't reach the connection server (${e.message}). Connect with codes instead.`, true); }
  }
  /** Join (or, `again`, get back in after a dropped connection). */
  async function join(code, again = false) {
    const room = String(code || '').replace(/^.*#join=/, '').trim();
    const no = why => { status(why, true); s.opened?.(false); s.opened = null; };  // (joinAtStart: not waited for)
    if (!/^[a-z0-9]{4,}$/.test(room)) return no('That invite link or code looks wrong.');
    if (!api.game) return no('Choose your game folder first, then open the invite again.');
    if (!again) {
      if (s.role === 'guest' && s.joined === room && !s.failed) return;  // already in (or on the way): pressing Join again changes nothing
      if (s.role) leave();
      s.role = 'guest'; s.joined = room; s.failed = ''; s.gen = 0; render(); status('Connecting to your friend…'); joinTimeout();
      api.guestLook(true);  // unless you picked one, you look different from your host
    }
    const session = s.session;
    try {
      const Peer = await loadPeer();
      if (s.session !== session) return;  // left meanwhile
      s.peer?.destroy();
      const peer = s.peer = new Peer(), mine = () => s.peer === peer && s.session === session && !peer.destroyed;
      // Getting back in: tried again if this attempt goes nowhere (no answer, no error).
      if (again) { clearTimeout(s.retry); s.retry = setTimeout(() => { if (s.lost && !s.links.length) retrySoon(); }, 10000); }
      peer.on('open', () => {
        if (!mine()) return;
        const c = peer.connect('plotplanner-' + room, {reliable: true, serialization: 'raw'});
        c.on('open', () => {
          if (!mine()) return c.close();
          addLink(fromPeerConn(c));
          peer.disconnect();  // in: the server isn't needed any more (the connection to the host stays)
        });
        if (c.peerConnection) watch(c.peerConnection, mine);
      });
      peer.on('error', e => {
        if (!mine() || s.links.length) return;  // in already: the server going away doesn't matter
        if (s.lost) return retrySoon();
        failed(e.type === 'peer-unavailable' ? "That invite isn't open any more: the host may have stopped sharing. Ask for a new invite."
          : `The connection server: ${serverError(e)}. Ask your friend to connect with codes instead.`);
      });
    } catch (e) {
      if (s.session !== session) return;
      if (s.lost) retrySoon(); else failed(`Couldn't reach the connection server (${e.message}). Ask your friend to connect with codes instead.`);
    }
  }
  /** A guest's join that didn't work: said, with Try again (the panel stays on it). */
  function failed(why) {
    s.failed = why; clearTimeout(s.joinTimer); s.peer?.destroy(); s.peer = null; render(); status(why, true, true);
    if (!s.coming) { s.opened?.(false); s.opened = null; }  // (a house opening: joinAtStart waits for it)
    if (!s.had) api.guestLook(false);
    api.joinOver();
  }
  /** A dropped guest: another go in a moment, until the minute is up. */
  function retrySoon() {
    clearTimeout(s.retry);
    if (!s.lost) return;
    if (performance.now() > s.lost) {
      const house = s.lostHouse;
      leave(`Couldn't get back into ${house}. You have your own copy of the house now.`, false, true);
      return houseClosed(`Lost the connection to ${house}`, "The connection couldn't be made again. ");
    }
    s.retry = setTimeout(() => { if (s.lost && s.role === 'guest' && !s.links.length) join(s.joined, true); }, RETRY_EVERY);
  }

  // Codes by hand: the host makes one, the friend pastes it and gets one back, the host pastes that. Each code carries
  // its own number, so a host can have several out at once (one per friend) and the answers find theirs.
  const packCode = async obj => {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    const z = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    return 'PP2' + btoa(String.fromCharCode(...z));
  };
  const unpackCode = async code => {
    const b = atob(code.trim().replace(/^PP\d/, '').replace(/\s+/g, '')), z = Uint8Array.from(b, c => c.charCodeAt(0));
    const o = JSON.parse(await new Response(new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
    return o.desc ? o : {desc: o, id: null};  // (an older code: the description alone)
  };
  const gathered = pc => new Promise(res => {
    if (pc.iceGatheringState === 'complete') return res();
    const t = setTimeout(res, 4000);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
  const manual = new Map();  // a host's codes out: number -> its connection, until answered
  /** Says so when the two browsers can't reach each other. */
  function watch(pc, current = () => true) {
    pc.addEventListener('iceconnectionstatechange', () => {
      console.info('Together: connection', pc.iceConnectionState);
      if (!current()) return;
      if (pc.iceConnectionState === 'disconnected' && s.synced) status('The connection is stalling…', true);
      if (pc.iceConnectionState === 'connected' && s.synced) status(s.role === 'guest' ? `You're in ${hostHouse()}.` : 'Connected.');
      if (pc.iceConnectionState !== 'failed') return;
      if (s.lost) return retrySoon();
      const why = "Couldn't connect: your two browsers can't reach each other directly (a firewall, VPN or strict network in between). Try another network, or turn off the VPN.";
      // (The house on its way in already: what follows its connection closing handles it.)
      if (s.role === 'guest' && !s.synced && !s.had && !s.coming) failed(why); else status(why, true, true);
    });
  }
  /** Joining that hasn't got anywhere after a while: say so. */
  function joinTimeout(byCode = false) {
    clearTimeout(s.joinTimer);
    s.joinTimer = setTimeout(() => {
      if (s.role !== 'guest' || s.synced || s.failed) return;
      status(byCode ? 'Waiting for your friend to paste your code…'
        : "Still not connected. If the connection doesn't come through, your friend's invite may be old, or a firewall or VPN is in the way: ask your friend to connect with codes instead.", !byCode);
    }, 20000);
  }
  async function manualHost() {
    const box = $('togManualBox'); box.hidden = false;
    $('togManualText').textContent = 'Making your code…'; $('togCode').value = ''; $('togAnswer').value = '';
    const session = s.session, id = Math.random().toString(36).slice(2, 8);
    const pc = new RTCPeerConnection({iceServers: await iceServers()});
    if (s.session !== session) return pc.close();
    manual.set(id, pc);
    const ch = pc.createDataChannel('plotplanner', {ordered: true});
    ch.onopen = () => { manual.delete(id); if (s.session !== session || s.role !== 'host') return pc.close(); addLink(fromChannel(ch, pc)); };
    watch(pc, () => s.session === session);
    await pc.setLocalDescription(await pc.createOffer()); await gathered(pc);
    if (s.session !== session) return;
    $('togCode').value = await packCode({id, desc: pc.localDescription});
    $('togManualText').textContent = 'Send this code to your friend. They paste it under "Join a friend" and send you a code back: paste their code below. (For another friend, make another code.)';
    $('togAnswerRow').hidden = false;
  }
  $('togAnswerBtn').onclick = async () => {
    try {
      const {id, desc} = await unpackCode($('togAnswer').value);
      const pc = manual.get(id) ?? (id === null && manual.size === 1 ? [...manual.values()][0] : null);
      if (!pc) return status("That code isn't an answer to one of your codes here: make a new code and send the new code to your friend.", true);
      await pc.setRemoteDescription(desc);
      $('togAnswer').value = ''; $('togManualBox').hidden = true;
      status('Connecting…');
    }
    catch (e) { status(`That code didn't work: ${e.message}`, true); }
  };
  async function manualGuest() {
    if (!api.game) return status('Choose your game folder first.', true);
    let offer; try { offer = await unpackCode($('togJoinCode').value); } catch { return status("What you pasted doesn't look like a code from PlotPlanner.", true); }
    if (s.role) leave();
    s.role = 'guest'; s.joined = null; s.failed = ''; s.gen = 0; render(); joinTimeout(true);
    api.guestLook(true);  // unless you picked one, you look different from your host
    const session = s.session;
    const pc = new RTCPeerConnection({iceServers: await iceServers()});
    if (s.session !== session) return pc.close();
    s.manualPc = pc;
    pc.ondatachannel = e => {  // it may be open already when it's announced: then onopen never comes
      const ch = e.channel, go = () => { if (!ch.linked && s.session === session) { ch.linked = true; addLink(fromChannel(ch, pc)); } };
      if (ch.readyState === 'open') go(); else ch.onopen = go;
    };
    watch(pc, () => s.session === session);
    try {
      await pc.setRemoteDescription(offer.desc);
      await pc.setLocalDescription(await pc.createAnswer()); await gathered(pc);
    } catch (e) { if (s.session === session) failed(`That code didn't work: ${e.message}`); return pc.close(); }
    if (s.session !== session) return;
    const box = $('togManualBox'); box.hidden = false; $('togAnswerRow').hidden = true;
    $('togCode').value = await packCode({id: offer.id, desc: pc.localDescription});
    $('togManualText').textContent = 'Send this code back to your friend. You join their house as soon as they paste the code.';
  }

  // ---------- people ----------
  const hello = () => ({id: me.id, name: me.name, spec: api.charaSpec(), minion: api.minionPick(), ver: api.gameVersion, host: s.role === 'host', color: me.color, naming: s.naming || undefined});
  function addLink(L) {
    if (!s.role) { try { L.close(); } catch {} return; }  // left meanwhile
    s.links.push(L); L.heard = performance.now();
    L.onMessage = m => {
      if (!s.links.includes(L)) return;  // a link that has ended, or from before a leave
      L.heard = performance.now();
      if (m.t === 'hi') return;
      if (m.t === 'open') for (const p of s.people.values()) p.selMsg = null;  // (what they select from now on is newer than the house's list)
      // Who's here and where: at once. The house's changes: in turn (each may wait for a model).
      if (['hello', 'you', 'sel', 'pose', 'leave', 'bye'].includes(m.t)) return now(L, m);
      queued(() => receive(L, m));
    };
    L.onClose = () => {
      s.links = s.links.filter(x => x !== L);
      // (In turn: the person's last changes, still in the queue, are applied first, then they go.)
      queued(() => {
        const gone = [...s.people.values()].filter(p => p.link === L), h = hostHouse();
        for (const p of gone) {
          dropPerson(p.id);
          if (s.role === 'host') { broadcast({t: 'bye', from: p.id}); if (!L.left) s.dropped.add(p.id); }
        }
        if (s.role === 'guest') {
          const had = s.had || s.synced, house = s.lostHouse || h;
          // The host stopped, or a connection made with codes (it can't be made again alone): out. Dropped: back in.
          if (L.left || !s.joined) {
            if (had) {
              const who = gone.find(p => p.host)?.name || 'The host';
              leave(L.left ? `${who} stopped sharing. You have your own copy of the house now.` : `The connection to ${house} closed. You have your own copy of the house now.`, false, !L.left);
              if (L.left) houseClosed(`${who} stopped sharing`, ''); else houseClosed(`Lost the connection to ${house}`, '');
            }
            else if (L.left) leave('The host stopped sharing before their house got here.', true, true);
            else failed('The connection closed before the house got here. Ask your friend for new codes.');
          }
          else if (had || s.lost) {
            if (!s.lost) {
              // (What's changed here meanwhile, and what was on its way, is made again on their house once back: opened.)
              s.synced = false; s.lost = performance.now() + RETRY_FOR; s.lostHouse = h; render();
              status(`Lost the connection to ${h}. Trying to get back in…`, true, true);
            }
            retrySoon();
          }
          else failed('The connection closed before the house got here. Try again, or ask for a new invite.');
        } else if (s.role === 'host') {
          const who = gone.map(nameOf).join(', ');
          if (who) status(`${who} ${L.left ? 'left' : 'lost the connection'}.`, false, true);
          render();
        }
      });
    };
    clearTimeout(s.joinTimer);
    L.send({t: 'hello', ...hello()});
    s.sentSel = undefined; s.sentPose = '';  // where you are and what you hold: told again, for them
    if (s.role === 'host') {
      for (const p of s.people.values()) if (p.link !== L) {  // everyone already here, and what they hold
        L.send({t: 'hello', ...p.hello});
        if (p.sel) L.send({t: 'sel', g: s.gen, from: p.id, u: p.sel});
      }
      queued(() => sendOpen(L));  // the house as it is between two applied changes, so none falls between
    }
  }
  const queued = f => { const session = s.session; s.queue = s.queue.then(() => s.session === session ? f() : null).catch(e => console.error('Together:', e)); };
  function sendOpen(L) {
    if (!s.links.includes(L)) return;
    api.flushTransforms();  // (the moves not yet written into the save, a drag going on included: as they are now)
    // (With what everyone has selected: a guest who is still opening the house can't place it yet.)
    const sels = {[me.id]: api.sel && api.meta.get(api.sel) ? uidOf(api.meta.get(api.sel).entry) : null};
    for (const p of s.people.values()) if (p.sel) sels[p.id] = p.sel;
    L.send({t: 'open', g: s.gen, save: api.cur.save, name: api.cur.name, uids: listUids(), sels, qs: Object.fromEntries(s.doneQ)});
  }
  function person(id, link) {
    let p = s.people.get(id);
    if (!p) { p = {id, link, name: '', color: freeColor(), host: false, avatar: null, next: null, minion: null, mark: null, selLabel: null, hello: null, sel: null, pose: null, track: []}; s.people.set(id, p); }
    return p;
  }
  const freeColor = () => COLORS.find((c, i) => i && c !== me.color && ![...s.people.values()].some(p => p.color === c)) || COLORS[1 + s.people.size % (COLORS.length - 1)];
  function dropPerson(id) {
    const p = s.people.get(id); if (!p) return;
    p.gone = true;
    removeAvatar(p.avatar); removeAvatar(p.next); removeAvatar(p.minion); p.avatar = p.next = p.minion = null;
    api.markItem(id, null);
    removeSprite(p.mark); removeSprite(p.selLabel);
    if (s.warnFrom === id) { s.warn = ''; s.warnFrom = null; }
    s.people.delete(id); render(); api.wake();
  }
  function removeAvatar(a) {
    if (!a) return;
    api.scene.remove(a.root); removeSprite(a.label);
    a.mixer.stopAllAction(); a.mixer.uncacheRoot(a.root);
    api.releaseCharacter(a);  // its bones' texture, and its look's textures once nobody wears it
  }
  function removeSprite(sp) { if (!sp) return; sp.removeFromParent(); sp.material.map.dispose(); sp.material.dispose(); sp.userData.off?.dispose(); }
  function broadcast(m, except = null) { for (const L of s.links) if (L !== except) L.send(m); }

  /** Out of the session. `note`: said under the Together button too, while the panel is closed; `bad`: as a problem. */
  function leave(why, note = false, bad = false) {
    const was = s.role, wasIn = s.synced || !!s.lost || s.had;
    s.session++;
    clearInterval(s.timer); s.timer = 0; clearInterval(s.poseTimer); s.poseTimer = 0; clearTimeout(s.retry); clearTimeout(s.joinTimer);
    // Said first (the others can tell leaving from a lost connection), then closed once it's had a moment to go out.
    const links = s.links, peer = s.peer;
    for (const L of links) { L.onClose = null; L.onMessage = null; L.send({t: 'leave'}); }
    setTimeout(() => { for (const L of links) { L.closed = true; try { L.close(); } catch {} } peer?.destroy(); }, 300);
    for (const pc of manual.values()) pc.close();
    manual.clear(); if (!links.length) s.manualPc?.close(); s.manualPc = null;  // (an open one closes with its link)
    s.links = []; s.peer = null; s.room = null; s.joined = null; s.role = null; s.synced = false; s.failed = ''; s.lost = 0; s.warn = ''; s.dropped.clear();
    s.had = false; s.lostHouse = ''; s.warnFrom = null; s.coming = false; s.redo = null; s.doneQ.clear();
    me.color = null; s.save = null; s.pending.clear(); s.ghosts.clear(); s.gone.clear(); s.held.clear();
    if (was === 'guest' && !wasIn) api.guestLook(false);
    for (const id of [...s.people.keys()]) dropPerson(id);
    s.known.clear(); s.byUid.clear();
    render(); status(why || '', bad, note);
    s.opened?.(false); s.opened = null;
    if (location.hash.startsWith('#join=')) history.replaceState(null, '', location.pathname + location.search);  // a reload doesn't join again
    if (was) api.sessionEnded(was === 'guest' && wasIn);
    api.joinOver();
  }
  // A tab closed or reloaded: said, so the others don't wait a minute for it to come back.
  addEventListener('pagehide', () => { for (const L of s.links) L.send({t: 'leave'}); });
  let beatAt = 0;
  setInterval(() => {
    const now = performance.now();
    if (now - beatAt > HEARTBEAT * 2) for (const L of s.links) L.heard = now;  // held up here (a house opening): not them
    beatAt = now;
    for (const L of [...s.links]) {
      if (now - L.heard > SILENT) { console.info('Together: a connection went quiet'); L.ended(); }
      else L.send({t: 'hi'});
    }
  }, HEARTBEAT);

  // ---------- the house's items, by id ----------
  /** Every entry in the save: fn(entry, the list it's in, the entry it stands on). */
  function walkSave(fn) {
    const go = (list, parent) => { for (const e of list || []) { fn(e, list, parent); if (e.attachments) s.listOwner.set(e.attachments, e); go(e.attachments, e); } };
    go(api.cur.save?.interiorFurniture, null);
  }
  function listUids() { const out = []; walkSave(e => out.push(uidOf(e))); return out; }
  function uidOf(entry) {
    let u = s.uid.get(entry);
    if (!u) { u = me.id + '-' + (s.next++); s.uid.set(entry, u); }
    return u;
  }
  /** What an item stands on, by id: from the save, so it's the same everywhere (an item standing on one without a
   *  model here has no parent object, see openSaveNow). */
  const parentUid = o => {
    const m = api.meta.get(o); if (!m) return null;
    const pe = s.listOwner.get(m.list) ?? (m.parent ? api.meta.get(m.parent).entry : null);
    return pe ? uidOf(pe) : null;
  };
  /** An item as it is sent: its entry (without what stands on it), with its place as it is now. Its parts are the
   *  entry's own (looked at every tick, it isn't copied): kept, it's copied first (keep()), or a dye changed in place
   *  changed what was kept too, and went unseen. */
  function itemState(o) {
    const e = api.meta.get(o).entry, t = api.transformOf(o);
    const {attachments, ...rest} = e;
    return {...rest, transform: {...e.transform, location: t.location, rotation: t.rotation}};
  }
  const entryState = e => { const {attachments, ...rest} = e; return rest; };
  /** What everyone has of an item, kept: a copy, its own. */
  const keep = (u, st, p) => s.known.set(u, {sig: sig(st, p), st: structuredClone(st), p});
  const sig = (st, p) => canon([st, p]);
  /** The parts of an item that differ: top-level keys, and each of its properties (a dye, an effect, a wallpaper). */
  function changed(a, b) {
    const out = [];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (k === 'properties' && a[k] && b[k] && typeof a[k] === 'object' && typeof b[k] === 'object') {
        for (const j of new Set([...Object.keys(a[k]), ...Object.keys(b[k])])) if (!same(a[k][j], b[k][j])) out.push('properties.' + j);
      } else if (!same(a[k], b[k])) out.push(k);
    }
    return out;
  }
  /** `cur` with the parts `f` of `e` put in (f null: all of e). */
  function merged(cur, e, f) {
    if (!f) return structuredClone(e);
    const m = structuredClone(cur);
    for (const k of f) {
      const [a, b] = k.split('.');
      if (b) { const src = e[a] || {}; if (!m[a] || typeof m[a] !== 'object') m[a] = {}; if (b in src) m[a][b] = structuredClone(src[b]); else delete m[a][b]; }
      else if (a in e) m[a] = structuredClone(e[a]); else delete m[a];
    }
    return m;
  }

  /** Start comparing: what's there now counts as sent (for the host, when sharing starts; for a guest, once the host's
   *  house is open here). */
  function startSharing() {
    s.known.clear(); s.byUid.clear(); s.ghosts.clear(); s.gone.clear(); s.pending.clear(); s.lastQ.clear(); s.held.clear(); s.save = api.cur.save; s.houseAgain = false;
    const objOf = new Map(); for (const o of api.objs) { const m = api.meta.get(o); if (m) objOf.set(m.entry, o); }
    walkSave((e, list, pe) => {
      const u = uidOf(e), o = objOf.get(e);
      if (o) { s.byUid.set(u, o); keep(u, itemState(o), parentUid(o)); }
      else { s.ghosts.set(u, {entry: e, list, parent: pe}); keep(u, entryState(e), pe ? uidOf(pe) : null); }
    });
    s.house = api.houseSnap();
    clearInterval(s.timer); s.timer = setInterval(tick, TICK);
    clearInterval(s.poseTimer); s.poseTimer = setInterval(sendPose, POSE_EVERY);
  }
  function tick() {
    if (!s.synced) return;
    if (!api.cur.save || api.opening) return;  // a house opening here: looked at once it's in
    if (api.cur.save !== s.save) return houseChanged();
    if (s.links.length) sendChanges();
    sendSelection();
  }
  /** Another house opened here. The host's: shared instead, everyone taken there. (A guest leaves first, see openSave.) */
  function houseChanged() {
    if (s.role !== 'host') return leave(`You opened another house and left ${hostHouse()}.`, true);
    s.gen++; startSharing(); s.sentSel = undefined; s.sentPose = '';
    for (const p of s.people.values()) { p.sel = null; showSel(p); forgetWhere(p); }
    for (const L of s.links) queued(() => sendOpen(L));
    if (s.links.length) status(`Everyone here now sees ${api.cur.name.replace(/\.json$/i, '')}.`, false, true);
  }
  /** What changed here since the last look, out: from the host to everyone; from a guest to the host, to be put in order. */
  function sendChanges() { for (const [key, msg] of changes()) out(key, msg); }
  /** What changed here since the last look: [what (an item's id, or 'house'), its message], counted as sent. */
  function changes() {
    const g = s.gen, seen = new Set(), host = s.role === 'host', inSave = new Set(), list = [];
    walkSave(e => inSave.add(e));
    const held = new Set(), withModel = new Set();
    for (const o of api.objs) { const m = api.meta.get(o); if (m) withModel.add(m.entry); }
    // Back with one (a copy, an undo): what stands on it without a model here goes out too, right after it (it isn't in
    // the scene to be seen, and what has a model further up stands on it).
    const ghostsOn = pe => (pe.attachments || []).forEach((a, i) => {
      if (withModel.has(a)) return;  // (one with a model: its own turn below)
      const au = uidOf(a);
      if (!s.known.has(au)) {
        const st = entryState(a); s.ghosts.set(au, {entry: a, list: pe.attachments, parent: pe}); keep(au, st, uidOf(pe)); s.gone.delete(au);
        list.push([au, {t: 'item', g, u: au, e: structuredClone(st), p: uidOf(pe), i, src: me.id, n: true}]);
      }
      ghostsOn(a);
    });
    for (const o of api.objs) {
      const m = api.meta.get(o); if (!m) continue;
      const u = uidOf(m.entry); seen.add(u); s.byUid.set(u, o);
      if (api.isDragging(o)) held.add(u);
      const p = parentUid(o), x = sig(itemState(o), p), k = s.known.get(u);
      if (k?.sig === x) continue;
      const st = structuredClone(itemState(o)), msg = {t: 'item', g, u, e: st, p, i: m.list.indexOf(m.entry), src: me.id};
      if (!k) { msg.n = true; s.gone.delete(u); }  // new here, or back (an undo): not a late change to a deleted one
      else if (!host) msg.f = changed(k.st, st);
      s.known.set(u, {sig: x, st, p});
      list.push([u, msg]);
      if (msg.n) ghostsOn(m.entry);
    }
    // Let go: held, a friend's change to its other parts came in meanwhile and was taken; now it's sent as it is.
    for (const u of s.held) if (!held.has(u) && s.known.has(u)) s.known.get(u).sig = '';
    s.held = held;
    for (const [u, gh] of s.ghosts) if (inSave.has(gh.entry)) seen.add(u);  // (no model here: nothing to change, but still there)
    for (const u of [...s.known.keys()]) if (!seen.has(u)) {
      s.known.delete(u); s.byUid.delete(u); s.ghosts.delete(u); s.gone.add(u);
      list.push([u, {t: 'del', g, u, src: me.id}]);
    }
    const h = api.houseSnap();
    if (s.houseAgain || !same(h, s.house)) {
      const d = api.houseDiff(s.house, h); s.house = h; s.houseAgain = false;
      list.push(['house', {t: 'house', g, s: h, d, src: me.id}]);
    }
    return list;
  }
  /** A change made here, out. A guest's waits for the host's answer (see the top). */
  function out(key, msg) {
    if (s.role === 'host') return broadcast(msg);
    msg.q = ++s.seq; s.lastQ.set(key, msg.q);
    const w = s.pending.get(key);  // (one still unanswered: kept together with it, to send again after a drop)
    s.pending.set(key, {q: msg.q, at: performance.now(), msg: w ? joinMsgs(w.msg, msg) : msg});
    broadcast(msg);
  }
  /** Two unanswered changes to one thing as one: the later one's state, with the parts both changed. */
  function joinMsgs(a, b) {
    if (a.t !== b.t || b.t === 'del') return b;
    if (b.t === 'house') return {...b, d: {...a.d, ...b.d, fixtures: {...a.d?.fixtures, ...b.d?.fixtures}}};
    return {...b, n: a.n || b.n || undefined, f: a.f && b.f ? [...new Set([...a.f, ...b.f])] : undefined};
  }
  /** Sent again on the next look, as it is (with nothing changed: the host answers with how it is there). */
  function resend(key) { if (key === 'house') s.houseAgain = true; else { const k = s.known.get(key); if (k) k.sig = ''; } }
  /** A change made here to this (an item's id, or 'house') that hasn't gone out yet. */
  function unsent(key) {
    if (key === 'house') return !!s.house && !same(api.houseSnap(), s.house);
    const o = s.byUid.get(key), k = s.known.get(key);
    return !!o && !!k && api.objs.includes(o) && k.sig !== sig(itemState(o), parentUid(o));
  }
  /** A guest: is a change of mine to this still unanswered? (Not after a while: an answer lost doesn't hold it for good.) */
  function waiting(key) {
    const w = s.pending.get(key);
    if (w && performance.now() - w.at > ANSWER_WAIT) { s.pending.delete(key); return false; }
    return !!w;
  }
  function sendSelection() {
    const o = api.sel, u = o && api.meta.get(o) ? uidOf(api.meta.get(o).entry) : null;
    if (u === s.sentSel) return;
    s.sentSel = u; broadcast({t: 'sel', g: s.gen, from: me.id, u});
  }
  /** Where you are, often (it runs smoothly there): walking, your character's feet, turn and animation; flying, your
   *  view (its place and direction). Unchanged, now and then anyway, for anyone new. */
  function sendPose() {
    if (!s.synced || !s.links.length || api.opening || s.naming) return;
    const now = performance.now(), r3 = v => Math.round(v * 1000) / 1000, pose = api.pose();
    const p = pose.f ? {f: pose.f.map(r3), y: r3(pose.y), a: pose.a} : {c: pose.c.map(r3), d: pose.d.map(r3)};
    const key = JSON.stringify(p), quiet = now - s.poseAt;
    if (key === s.sentPose && quiet < 2000) return;
    s.sentPose = key; s.poseAt = now;
    broadcast({t: 'pose', g: s.gen, from: me.id, p: {...p, t: Math.round(now)}});
  }

  // ---------- receiving ----------
  /** Who's here, where they are and what they hold: handled as it comes (not behind a model that's loading). */
  function now(L, m) {
    if (s.role === 'host' && m.t === 'hello' && m.id !== me.id) {
      // A guest's colour is given out here, so everyone shows the same one; told to them, and to everyone with their hello.
      const p = person(m.id, L);
      if (!L.told) { L.told = true; L.send({t: 'you', color: p.color}); }
      m = {...m, host: false, color: p.color};
    }
    if (s.role === 'host' && ['sel', 'pose', 'hello'].includes(m.t)) broadcast(m, L);  // passed on to everyone else
    switch (m.t) {
      case 'hello': {
        if (m.id === me.id) return;
        const isNew = !s.people.get(m.id)?.hello, p = person(m.id, L), was = p.hello;
        p.link = L;  // (back in after a dropped connection: its new one; the old one closing later doesn't take them)
        p.name = String(m.name || '').slice(0, 24); p.host = !!m.host; if (m.color) p.color = m.color;
        m.spec = api.friendLook(m.spec);
        p.hello = {id: m.id, name: p.name, spec: m.spec, minion: m.minion, ver: m.ver, host: p.host, color: p.color, naming: m.naming || undefined};
        if (p.host && isNew && s.role === 'guest' && !s.had) api.guestLook(true, m.spec);  // unless you picked one, the look your host hasn't
        const news = () => status(m.naming ? 'A friend is joining…' : `${nameOf(p)} ${s.dropped.delete(p.id) ? 'is back' : 'joined'}.`, false, true);
        if (isNew) {
          if (m.ver && api.gameVersion && m.ver !== api.gameVersion) s.warnFrom = p.id, s.warn = `${nameOf(p)} has game version ${m.ver}, you have ${api.gameVersion}: items new in one version don't show in the other (they're kept in the house all the same).`;
          // (A guest hears of the host as it connects: "You're in …" follows once the house is open.)
          // (A guest: only those who come after them; the host's and the others' hellos as they connect aren't news.)
          if (s.role === 'host' || (s.synced && !p.host)) news();
        } else {
          if (was.naming && !m.naming) news();  // (they've given their name)
          if (p.minion && !same(p.minion.spec, api.friendMinion(p.hello).spec)) { removeAvatar(p.minion); p.minion = null; if (p.pose?.c) ensureMinion(p); }
          if (!same(was.spec, m.spec)) rebuildAvatar(p);
          else if (was.name !== p.name || was.color !== p.color) relabel(p);
        }
        render(); return;
      }
      case 'you': if (s.role === 'guest') { me.color = m.color; render(); } return;
      case 'leave': L.left = true; setTimeout(L.ended, 50); return;  // (ended here too: their side may not get to close it)
      case 'bye': dropPerson(m.from); return;
      case 'sel': { const p = s.people.get(m.from); if (!p) return; p.selMsg = m; p.sel = m.g === s.gen ? m.u : null; showSel(p); api.wake(); return; }
      case 'pose': {
        const p = s.people.get(m.from); if (!p || m.g < s.gen) return;  // (still in the house before)
        const was = p.pose; p.pose = m.p; p.poseGen = m.g;
        track(p, m.p); if (m.p.f) ensureAvatar(p); else ensureMinion(p);
        showWhere(p);
        if (!was || !!was.f !== !!m.p.f) render();
        // Woken only for a real change that shows here (the 2 s repeats, or a friend busy in another room, left the
        // view at full speed for good).
        if (!was || (!same({...was, t: 0}, {...m.p, t: 0}) && (seen(m.p) || seen(was)))) api.wake();
        return;
      }
    }
  }
  const _seen = new THREE.Vector3();
  const seen = pose => api.inView(_seen.fromArray(pose.f || pose.c), pose.f ? undefined : 0);
  /** The house's messages, in turn. */
  async function receive(L, m) {
    if (m.t === 'open') return opened(L, m);
    if (!s.synced) return;
    // Only into the house they were made in, and not while another is opening here.
    if ((m.g ?? 0) !== s.gen || api.opening || api.cur.save !== s.save) return;
    if (s.role === 'host') return ordered(L, m);
    // A guest: the host's word. An answer to my own change: the latest one counts (an older one, a newer of mine is on
    // its way). Someone else's, while mine to it is unanswered: mine was put after it, so it's skipped.
    const key = m.t === 'house' ? 'house' : m.u;
    // (The latest of mine counts even once it's no longer waited for: after the wait, or someone's delete.)
    if (m.src === me.id) { if (s.lastQ.get(key) !== m.q) return; s.pending.delete(key); }
    else if (m.t !== 'del' && waiting(key)) return;
    if (m.t === 'del') s.pending.delete(key);
    // Changed here again since (not sent yet): it goes out next, and the host's answer to that brings this one too.
    // (Sent even if the change is undone before then: as it is, for the host's answer.)
    else if (unsent(key)) { resend(key); return; }
    await apply(m);
  }
  /** The host: a guest's change, put in order. Applied (only the parts they changed, onto the item as it is here), then
   *  the item as it now is goes to everyone, them too. */
  async function ordered(L, m) {
    const answer = {src: m.src, q: m.q, g: s.gen};
    if (m.q > (s.doneQ.get(m.src) || 0)) s.doneQ.set(m.src, m.q);  // (said when they open the house again: see opened)
    if (m.t === 'house') {
      const h = api.housePatch(api.houseSnap(), m.d ?? api.houseDiff(api.houseSnap(), m.s));
      s.house = h; api.setHouse(h); api.wake();
      return broadcast({t: 'house', s: h, ...answer});
    }
    if (m.t === 'del') {
      await apply(m);
      return broadcast({t: 'del', u: m.u, ...answer});
    }
    // A change to one deleted (still on its way when it went): it stays deleted, and they're told.
    if (s.gone.has(m.u) && !m.n) return L.send({t: 'del', u: m.u, ...answer});
    const o = s.byUid.get(m.u);
    // Deleted here a moment ago: its 'del' goes out next. (Put back before that, there's none: they get it as it was.)
    if (o && !api.objs.includes(o)) { const k = s.known.get(m.u); return k ? L.send({t: 'item', u: m.u, e: k.st, p: k.p ?? null, ...answer}) : L.send({t: 'del', u: m.u, ...answer}); }
    const gh = s.ghosts.get(m.u), cur = o ? itemState(o) : gh ? entryState(gh.entry) : null;
    const done = await apply({...m, e: cur ? merged(cur, m.e, m.f) : m.e});
    if (!done) return L.send({t: 'del', u: m.u, ...answer});  // what it stands on is gone here
    // The item as it is here now (held in a drag here: where it's held), to everyone. (Deleted here while its model
    // loaded: its 'del' has gone out.)
    const o2 = s.byUid.get(m.u), k2 = s.known.get(m.u);
    if (!(o2 && api.objs.includes(o2)) && !k2) return L.send({t: 'del', u: m.u, ...answer});
    const st = o2 && api.objs.includes(o2) ? itemState(o2) : k2.st;
    if (o2) keep(m.u, st, done.p);
    broadcast({t: 'item', u: m.u, e: st, p: done.p, i: done.i, ...(cur ? {} : {n: true}), ...answer});
  }
  /** An item change, a deletion or the house, applied here. Item: returns {p, i} (its parent and place), or null. */
  async function apply(m) {
    if (m.t === 'house') { s.house = structuredClone(m.s); api.setHouse(m.s); api.wake(); return null; }
    if (m.t === 'del') {
      const o = s.byUid.get(m.u), gh = s.ghosts.get(m.u);
      s.known.delete(m.u); s.byUid.delete(m.u); s.ghosts.delete(m.u); s.gone.add(m.u);
      if (o && api.objs.includes(o)) {
        for (const x of api.family(o)) forget(uidOf(api.meta.get(x).entry));
        walkEntry(api.meta.get(o).entry, forget);
        api.removeItem(o);
      } else if (gh) {
        // (What stands on it with a model here: in the scene on its own, see openSaveNow. Taken away with it.)
        const on = new Set(); (function w(e) { for (const a of e.attachments || []) { on.add(a); w(a); } })(gh.entry);
        walkEntry(gh.entry, forget);  // (first: taking them away takes them out of its list)
        for (const x of [...api.objs]) if (on.has(api.meta.get(x)?.entry) && api.objs.includes(x)) api.removeItem(x);
        const i = gh.list.indexOf(gh.entry); if (i >= 0) { gh.list.splice(i, 1); api.edited(); }
      }
      for (const p of s.people.values()) if (p.sel === m.u) showSel(p);
      api.wake(); return null;
    }
    let o = s.byUid.get(m.u);
    // Deleted here a moment ago: its 'del' goes out next (or, put back meanwhile, it's sent as it is, for the host's answer).
    if (o && !api.objs.includes(o)) { resend(m.u); return null; }
    const gh = s.ghosts.get(m.u);
    if (o) {
      // Held in a drag here: its other parts are taken, its place stays ours (sent when we let go).
      const want = api.isDragging(o) ? {...m.e, transform: itemState(o).transform} : m.e;
      const done = api.updateItem(o, want);  // (its entry and place at once; a new wallpaper's model may load after)
      keep(m.u, want === m.e ? itemState(o) : m.e, parentUid(o));  // (before the wait: a look meanwhile doesn't send it back)
      await done;
    } else if (gh) {
      for (const k of Object.keys(gh.entry)) if (k !== 'attachments' && !(k in m.e)) delete gh.entry[k];
      Object.assign(gh.entry, structuredClone(m.e));
      keep(m.u, entryState(gh.entry), m.p ?? null); api.edited();
    } else {
      s.gone.delete(m.u);
      const parent = m.p ? s.byUid.get(m.p) : null, parentGhost = m.p ? s.ghosts.get(m.p) : null;
      if (m.p && !(parent && api.objs.includes(parent)) && !parentGhost) return null;  // what it stood on is gone here
      const entry = {...structuredClone(m.e), attachments: []};
      o = parentGhost ? null : await api.addItem(entry, parent, m.i);
      if ((m.g ?? 0) !== s.gen || api.cur.save !== s.save) { if (o) api.removeItem(o); return null; }  // another house opened while it loaded
      if (o) { s.uid.set(api.meta.get(o).entry, m.u); s.byUid.set(m.u, o); keep(m.u, itemState(o), m.p ?? null); }
      else {
        // No model for it here (or it stands on one that has none): kept in the save all the same.
        const list = parentGhost ? (parentGhost.entry.attachments ??= []) : parent ? (api.meta.get(parent).entry.attachments ??= []) : (api.cur.save.interiorFurniture ??= []);
        list.splice(Math.min(m.i ?? list.length, list.length), 0, entry);
        s.uid.set(entry, m.u); s.ghosts.set(m.u, {entry, list, parent: parentGhost?.entry ?? (parent ? api.meta.get(parent).entry : null)});
        keep(m.u, entryState(entry), m.p ?? null); api.edited();
      }
    }
    for (const p of s.people.values()) if (p.sel === m.u) showSel(p);
    api.wake();
    o = s.byUid.get(m.u);
    const m2 = o ? api.meta.get(o) : null, gh2 = s.ghosts.get(m.u);
    return {p: m.p ?? null, i: m2 ? m2.list.indexOf(m2.entry) : gh2 ? gh2.list.indexOf(gh2.entry) : 0};
  }
  /** Forget an item's id (with it gone: deleted along with what it stood on). */
  function forget(u) { s.known.delete(u); s.byUid.delete(u); s.ghosts.delete(u); s.gone.add(u); }
  function walkEntry(e, fn) { for (const a of e.attachments || []) { fn(uidOf(a)); walkEntry(a, fn); } }

  /** A guest: the host's house, opened here (joining, after a dropped connection, or the host opened another). */
  async function opened(L, m) {
    if (s.role !== 'guest') return;
    const session = s.session;
    // Come after the start gave up waiting for it (it opened your own house instead): opened once that's done.
    if (api.starting?.() && !s.opened) { await api.afterStart(); if (s.session !== session || !s.links.includes(L)) return; }
    const back = !!s.lost, moved = s.synced;
    // Back after a dropped connection: what was changed here meanwhile, and what went out but wasn't answered (the host
    // says how far it got), is made again on their house once it's open. Kept until then: a connection that drops
    // again while it opens keeps it for the next go.
    const done = m.qs?.[me.id] ?? 0, redo = s.redo ?? [];
    if (back && api.cur.save === s.save && !api.opening)
      redo.push(...[...s.pending.entries()].filter(([, w]) => w.q > done).sort((a, b) => a[1].q - b[1].q).map(([k, w]) => [k, w.msg]), ...changes());
    s.redo = redo.filter(([, msg]) => !(msg.q <= done));
    s.synced = false; s.lost = 0; clearTimeout(s.retry); s.failed = ''; s.pending.clear();
    for (const p of s.people.values()) { p.sel = null; showSel(p); }
    render(); status(back ? `Back in ${hostHouse()}. Opening the house again…` : 'Opening the shared house…');
    s.coming = true;
    let ok; try { ok = await api.joinSave(m.save, m.name); } finally { s.coming = false; }
    const open = s.session === session && ok !== false && api.cur.save === m.save;
    // Left meanwhile, or the host did, or the connection dropped. The house that came is theirs to keep, or to get back
    // into: what's changed in it from now on is compared with it (and sent once back).
    if (s.session !== session || !s.links.includes(L)) { if (open) { adopt(m); s.opened?.(true); s.opened = null; } return; }
    if (ok === false) { leave('You stayed in your own house.'); return; }
    if (!open) { s.had = false; return leave(`You left ${hostHouse()} and opened another house.`, true); }  // (dropped in meanwhile)
    adopt(m); s.synced = true; s.lostHouse = ''; s.sentSel = undefined; s.sentPose = '';
    for (const [id, u] of Object.entries(m.sels || {})) { const p = s.people.get(id); if (p) p.sel = u; }
    for (const p of s.people.values()) { if (p.selMsg?.g === s.gen) p.sel = p.selMsg.u; showSel(p); }  // (a newer one came while it opened)
    const again = s.redo.filter(([, msg]) => (msg.g ?? 0) === s.gen), lost = s.redo.length - again.length;
    s.redo = null;
    for (const [key, msg] of again) out(key, {...msg});
    render();
    status(back ? `Back in ${hostHouse()}.` + (again.length ? ' What you changed meanwhile is sent again.' : lost ? ' What you changed meanwhile was in the house the host has since left.' : '')
      : moved ? `${nameOf(hostOf() || {host: true})} opened ${String(m.name || 'another house').replace(/\.json$/i, '')}: you're there too.`
      : `You're in ${hostHouse()}. Changes show for everyone here.`, false, true);
    s.opened?.(true); s.opened = null;
  }
  /** The host's house, open here: its items' ids (in the order the host listed them), compared from now on. */
  function adopt(m) {
    let i = 0; walkSave(e => s.uid.set(e, m.uids[i++]));
    s.gen = m.g ?? 0; s.had = true; startSharing();
    for (const p of s.people.values()) if (p.poseGen < s.gen) forgetWhere(p);
  }

  // ---------- what the others have selected: a line round it in their colour (the page's markItem), their name over it ----------
  function showSel(p) {
    const o = p.sel ? s.byUid.get(p.sel) : null;
    if (!o || !api.objs.includes(o)) return api.markItem(p.id, null);
    if (!p.selLabel) { p.selLabel = nameLabel(nameOf(p), p.color, 0.026); p.selLabel.userData.avatar = true; api.scene.add(p.selLabel); }
    api.markItem(p.id, o, p.color, nameOf(p), p.selLabel);
  }
  /** Hidden (and kept so: not shown by the page once its shader is ready, see compileAdded). */
  function hide(x) { if (x) { x.visible = false; delete x.userData.waitShown; } }

  // ---------- their characters, and where they look from ----------
  const NAME_OVER = 0.33;  // how far over the top of their head the name floats
  function ensureAvatar(p) {
    if (p.avatar || p.building || p.failedSpec === canon(p.hello?.spec)) return;
    p.building = buildAvatar(p).then(a => { if (!a) return; if (p.gone || p.avatar) return removeAvatar(a); p.avatar = a; showWhere(p); })
      .finally(() => { p.building = null; });
  }
  async function buildAvatar(p) {
    const spec = p.hello?.spec, a = await api.buildCharacter(spec);
    if (!a) { p.failedSpec = canon(spec); return null; }  // tried again only for another look
    if (p.gone || !same(p.hello?.spec, spec)) { removeAvatar(a); return null; }  // gone, or changed again meanwhile
    a.label = nameLabel(nameOf(p), p.color); a.label.position.y = a.top + NAME_OVER; a.root.add(a.label);
    a.yaw = p.pose?.y ?? 0; a.root.visible = false;
    if (p.pose?.f) a.root.position.fromArray(p.pose.f);
    a.root.rotation.y = a.yaw;
    api.scene.add(a.root);
    return a;
  }
  /** Their look changed: the new one is built while the old one stays, and takes its place once it's ready to show. */
  async function rebuildAvatar(p) {
    p.failedSpec = null;
    if (!p.avatar && !p.building) return;  // not shown yet: built in the new look when it is
    if (p.building) await p.building;
    const a = await buildAvatar(p);
    if (!a) return;
    if (p.gone) return removeAvatar(a);
    if (!p.avatar) { p.avatar = a; showWhere(p); return; }
    removeAvatar(p.next); p.next = a;
    a.root.position.copy(p.avatar.root.position); a.yaw = p.avatar.yaw; a.root.rotation.y = a.yaw;
    a.root.visible = !!p.pose?.f;
  }
  function relabel(p) {
    for (const a of [p.avatar, p.next]) if (a) { removeSprite(a.label); a.label = nameLabel(nameOf(p), p.color); a.label.position.y = a.top + NAME_OVER; a.root.add(a.label); }
    if (p.mark) { removeSprite(p.mark); p.mark = null; }
    if (p.selLabel) { api.markItem(p.id, null); removeSprite(p.selLabel); p.selLabel = null; }
    showWhere(p); showSel(p);
  }
  /** Their minion, for while they fly: built the first time, then kept. */
  function ensureMinion(p) {
    if (p.minion || p.hatching) return;
    const {spec, room, reach, top} = api.friendMinion(p.hello ?? undefined), key = canon(spec);
    if (p.failedMinion === key) return;
    p.hatching = api.buildCharacter(spec).then(a => {
      if (!a) { p.failedMinion = key; return; }  // (their name alone, then)
      Object.assign(a, {spec, room, reach, top, at: new THREE.Vector3(Infinity), movedAt: -Infinity, actIn: 4 + Math.random() * 8});
      if (p.gone || p.minion) return removeAvatar(a);
      a.root.visible = false; api.scene.add(a.root); p.minion = a; showWhere(p);
    }).finally(() => {
      p.hatching = null;
      if (!p.gone && p.minion && !same(p.minion.spec, api.friendMinion(p.hello).spec)) { removeAvatar(p.minion); p.minion = null; ensureMinion(p); }  // (another one meanwhile)
    });
  }
  /** Walking: their character; flying: their minion where their view is (step places it and their name). */
  function showWhere(p) {
    const walk = !!p.pose?.f;
    if (p.avatar) p.avatar.root.visible = walk;
    if (!p.pose?.c) { if (p.minion) p.minion.root.visible = false; hide(p.mark); }
  }
  /** Flying: their minion at their view, turned the way they look (and tipped a little that way), their name over it.
   *  Not shown right at your own eye ("Go to" puts you exactly where they look from). */
  const FLIES = 0.3;  // m/s from which it flies rather than hovers
  function hover(p, at, dt) {
    const m = p.minion, here = api.near(at.f, 0.7), inView = !here && api.inView(at.f, 0);
    if (here) hide(p.mark); else { nameMark(p).position.copy(at.f).y += m?.top ?? 0; p.mark.visible = true; }
    if (!m) { if (!at.still && inView) moving = true; return; }
    m.root.visible = inView;
    const now = performance.now(), went = m.at.distanceTo(at.f);
    if (went > FLIES * dt) m.movedAt = now;
    m.at.copy(at.f);
    if (!inView) return;
    if (went > 1e-4 || !at.still) moving = true;
    m.root.position.copy(at.f); m.root.rotation.set(at.v * 0.4, at.y, 0, 'YXZ');
    // (An act moves only its bones, as far as a metre or two, and the AO looks for a move of the whole: CutAO.sceneChanged.)
    if (m.now?.startsWith('act') && (m.nudge = !m.nudge)) m.root.position.y += 5e-4;
    // Flying, hovering, and while it hovers one of its own acts now and then (the game's idle animations).
    if (now - m.movedAt < 250) m.play(m.now = 'move');
    else if (m.now?.startsWith('act') && m.actions[m.now].isRunning()) { /* played to its end */ }
    else if (m.now === 'idle' && (m.actIn -= dt) <= 0) {
      m.actIn = 10 + Math.random() * 12;
      const acts = ['act1', 'act2'].filter(a => m.actions[a]);
      if (acts.length && api.roomFor(at.f, m.room, m.reach)) m.play(m.now = acts[Math.floor(Math.random() * acts.length)]);
    } else m.play(m.now = 'idle');
    m.mixer.update(dt);
  }
  /** Where they were was in the house before: not shown until they're in this one (their character stood there frozen,
   *  in a wall maybe, for as long as they were opening it). */
  function forgetWhere(p) { p.pose = null; p.track.length = 0; if (p.next) p.next.root.visible = false; showWhere(p); }
  /** Walking, without a character to show (it's being built, or can't be here): their name where they are. */
  function markAt(p, f) { nameMark(p).position.copy(f).y += 1.85; p.mark.visible = true; }
  /** Their name on its own (their character carries one itself). */
  function nameMark(p) {
    if (!p.mark) { p.mark = nameLabel(nameOf(p), p.color); p.mark.userData.avatar = true; api.scene.add(p.mark); }
    return p.mark;
  }
  /** A friend's steps as they came, a second's worth: their time, their feet (flying: their view), turn, animation,
   *  and flying how far they look down. */
  function track(p, pose) {
    const now = performance.now(), off = now - pose.t, fly = !pose.f;
    // Their clock against ours: the fastest arrival (least delay) so far, creeping up slowly (clocks drift apart).
    p.off = p.off === undefined || off < p.off ? off : p.off + (off - p.off) * 0.01;
    const tr = p.track, f = pose.f ?? pose.c;
    if (tr.length && tr.at(-1).fly !== fly) tr.length = 0;  // took off, or landed
    const last = tr.at(-1);
    if (last && pose.t <= last.t) return;
    if (last && Math.hypot(f[0] - last.f[0], f[1] - last.f[1], f[2] - last.f[2]) > 4) tr.length = 0;  // jumped there (a teleport): no gliding
    // Still until a moment ago (nothing is sent while nothing changes): the move began only now, not at the last word.
    else if (last && pose.t - last.t > 400) tr.push({...last, t: pose.t - POSE_EVERY});
    if (fly) {
      const [x, y, z] = pose.d, flat = Math.hypot(x, z);  // (looking straight down or up: no way to turn to, so it keeps its own)
      tr.push({t: pose.t, f, y: flat > 0.1 ? Math.atan2(x, z) : last?.y ?? 0, v: -Math.atan2(y, flat), fly});
    } else tr.push({t: pose.t, f, y: pose.y, a: pose.a, v: 0, fly});
    while (tr.length > 2 && tr[1].t < pose.t - 1000) tr.shift();
  }
  /** Where their character is now: BEHIND ms ago in their time, between the two steps around it. */
  const _at = new THREE.Vector3();
  function trackAt(p) {
    const tr = p.track; if (!tr.length) return null;
    const t = performance.now() - p.off - BEHIND;
    let i = tr.findIndex(x => x.t > t);
    if (i < 0) { const l = tr.at(-1); return {f: _at.fromArray(l.f), y: l.y, v: l.v, a: l.a, still: true}; }
    if (i === 0) { const f = tr[0]; return {f: _at.fromArray(f.f), y: f.y, v: f.v, a: f.a, still: false}; }
    const a = tr[i - 1], b = tr[i], k = (t - a.t) / (b.t - a.t);
    _at.set(a.f[0] + (b.f[0] - a.f[0]) * k, a.f[1] + (b.f[1] - a.f[1]) * k, a.f[2] + (b.f[2] - a.f[2]) * k);
    let d = b.y - a.y; d = Math.atan2(Math.sin(d), Math.cos(d));
    return {f: _at, y: a.y + d * k, v: a.v + (b.v - a.v) * k, a: k < 0.5 ? a.a : b.a, still: false};
  }
  /** A nameplate as the game draws them: pale letters with a dark edge and a glow in the person's colour, no box, the
   *  same size on screen however far. */
  function nameLabel(text, color, H = 0.036) {
    const c = document.createElement('canvas'), g = c.getContext('2d'), px = 44, font = `600 ${px}px "Trebuchet MS", "Segoe UI", system-ui, sans-serif`;
    g.font = font; const tw = Math.ceil(g.measureText(text).width), w = tw + 28, h = 72; c.width = w; c.height = h;
    const y = h / 2 + 2;
    g.font = font; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.shadowColor = color; g.shadowBlur = 12; g.strokeStyle = '#0e1a2c'; g.lineWidth = 7; g.strokeText(text, 14, y);
    g.shadowBlur = 0; g.fillStyle = '#f2f6ff'; g.fillText(text, 14, y);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({map: tex, depthTest: false, transparent: true, sizeAttenuation: false, toneMapped: false}));
    sp.scale.set(H * w / h, H, 1); sp.renderOrder = 11;
    return sp;
  }
  /** Every frame: the others' characters move along their steps, and play what they play (only those in view are
   *  animated); a new look takes over from the old one once it's ready to show. */
  let moving = false;
  function step(dt) {
    moving = false;
    for (const p of s.people.values()) {
      if (p.next && api.shown(p.next.root)) { removeAvatar(p.avatar); p.avatar = p.next; p.next = null; showWhere(p); }
      const at = p.pose && trackAt(p);
      if (!at) continue;
      if (p.pose.c) { hover(p, at, dt); continue; }
      if (!(p.avatar && api.shown(p.avatar.root))) { markAt(p, at.f); if (!at.still && api.inView(at.f)) moving = true; }
      else if (p.mark?.visible) hide(p.mark);
      for (const a of [p.avatar, p.next]) {
        if (!a) continue;
        a.root.position.copy(at.f); a.yaw = at.y; a.root.rotation.y = a.yaw;
        const inView = api.inView(a.root.position);
        a.root.visible = inView;  // (out of view: not drawn, not animated)
        if (!inView) continue;
        a.play(at.a); a.mixer.update(dt);
        if (!at.still || at.a !== 'idle') moving = true;
      }
    }
  }
  /** Drawn at full speed: a friend in view moving or playing something. One standing still, or hovering: slower
   *  (standing(): ms between the frames, 0 with nobody in view). */
  const busy = () => moving || [...s.people.values()].some(p => p.next);
  const standing = () => {
    const all = [...s.people.values()];
    return all.some(p => p.minion?.root.visible) ? 33 : all.some(p => p.avatar?.root.visible) ? 66 : 0;
  };
  /** To them: beside their character, or where their view is. */
  function goTo(p) {
    if (!p.pose) return;
    const at = p.pose.f ? (p.avatar?.root.position.toArray() ?? p.pose.f) : null;
    if (!api.goTo(p.pose.f ? {f: at, y: p.pose.y} : {c: p.pose.c, d: p.pose.d}))
      status(`There's no floor to stand on where ${nameOf(p)} is: fly there instead (walk mode off).`, true);
    else show(false);
  }

  // An invite link opened (the page loaded with it, or it was pasted into the address bar): join.
  const inviteRoom = () => /#join=([a-z0-9]+)/.exec(location.hash)?.[1];
  function checkInvite() {
    const room = inviteRoom();
    if (!room) return;
    if (s.role === 'guest' && s.joined === room) { if (!s.synced && !s.coming) show(true); return; }  // this one: on its way, or it failed (Try again)
    if (s.role === 'host' || s.synced || s.lost) {  // in a session: not left for another
      show(true); return status(s.role === 'host' ? 'You are sharing your house: stop sharing first to join a friend.' : "Leave this house first to join another friend's house.", true);
    }
    $('togJoinCode').value = room; show(true);
    if (!me.name && !s.asked) {  // your friend would see "Guest": asked first
      if (s.role) leave();  // (an earlier join that failed or is still on its way: the Join button is back)
      s.asked = true; s.waitName = room; status('Enter the name your friend should see, then press Join.');
      return $('togName').focus();
    }
    join(room);
  }
  addEventListener('hashchange', () => { if (!api.starting?.()) checkInvite(); });  // (the page's start checks when it is done)

  /** Where the friends who walk here stand, for the doors. */
  const walkers = () => [...s.people.values()].filter(p => p.pose?.f && p.avatar).map(p => p.avatar.root.position);

  return {step, busy, standing, walkers, checkInvite, get active() { return !!s.role; }, get role() { return s.role; },
    get others() { return s.people.size; }, get hostHouse() { return hostHouse(); },
    /** Hosting with friends here (closing the page would end it for them). */
    get hosting() { return s.role === 'host' && s.people.size > 0; },
    /** On the way into a friend's house, or in it (not a join that failed). */
    get joining() { return s.role === 'guest' && !s.failed; },
    /** The friend's house has come (open, or opening now). */
    get arrived() { return s.role === 'guest' && (s.synced || s.had || s.coming); },
    get invited() { return !!inviteRoom(); },
    get name() { return me.name; }, setName, naming: on => { s.naming = on; },
    /** A guest in the host's house (or getting back in): not one still joining, or whose join failed. */
    get inHouse() { return s.role === 'guest' && (s.synced || !!s.lost || s.had); },
    noteAgain,
    /** Opens or closes the panel (Settings lies in the same place). */
    showPanel: show,
    /** Where the others' characters stand (their feet); flying, the floor spot they'd stand on at that eye height. */
    feet: () => [...s.people.values()].filter(p => p.pose).map(({pose: {f, c}}) => f ?? [c[0], c[1] - 1.6, c[2]]),
    /** Everyone's names in the picture now (the page keeps its outlines off them). */
    plates: () => [...s.people.values()].flatMap(p => [p.selLabel, p.mark, p.avatar?.label]).filter(x => x?.visible && x.parent?.visible),
    /** Started with an invite: joined while the loading screen is up, the friend's house opened behind it. True once
     *  it's open; false if the join failed or took longer than `ms` (the house may still come later). */
    joinAtStart(ms) {
      const room = inviteRoom();
      if (!room) return Promise.resolve(false);
      return new Promise(res => {
        // (Not while the house is opening: the start would open another over it.)
        const late = () => { if (s.opened !== res) return; if (s.coming) return setTimeout(late, 500); s.opened = null; res(false); };
        s.opened = res; setTimeout(late, ms);
        $('togJoinCode').value = room; join(room);
      });
    },
    leave,
    /** Your character changed: the others build it again. */
    charaChanged: () => { if (s.role) broadcast({t: 'hello', ...hello()}); },
    /** For tests: who's here and what we see of them. */
    debug: () => ({role: s.role, synced: s.synced, gen: s.gen, links: s.links.length, items: s.known.size, ghosts: s.ghosts.size, pending: s.pending.size,
      lost: !!s.lost, failed: s.failed, color: me.color, room: s.room,
      people: [...s.people.values()].map(p => ({name: p.name, color: p.color, host: p.host, avatar: !!p.avatar, look: p.avatar?.key?.length, next: !!p.next, shown: !!p.avatar?.root.visible,
        at: p.avatar?.root.position.toArray().map(v => +v.toFixed(2)), anim: p.pose?.a, walking: !!p.pose?.f, mark: !!p.mark?.visible, minion: p.minion && {kind: p.minion.spec.minion, shown: p.minion.root.visible && api.shown(p.minion.root), at: p.minion.root.position.toArray().map(v => +v.toFixed(2)), now: p.minion.now}, sel: p.sel, marked: !!p.selLabel?.visible}))})};
}
