// ---------- Together: edit one house with friends, browser to browser ----------
// One of you hosts the house you have open and sends the others an invite link; whoever opens it gets the same house
// and from then on every change on either side shows on the other: items placed, moved, turned, dyed, deleted, their
// wallpaper and effect switch, and the house itself (style, size, fixtures). Walking, you see each other's character
// run around with a name over its head; editing, a box in the other's colour shows what they have selected.
//
// No server of ours: the browsers talk directly (WebRTC). To find each other they swap a short "how to reach me" note,
// through PeerJS's free public server, or, if that's down or blocked, as codes you copy and paste to each other.
// Only those notes go through it; the house and the edits go straight from browser to browser.
//
// How the edits travel: every item gets an id both sides agree on (the host numbers the save's items in order and
// sends the numbers with it; new items get the placer's own prefix). A few times a second each side compares every
// item with what it last sent or received, and sends what changed: the whole item (its place, turn and properties),
// or that it's gone. The last change wins. Each keeps their own undo, which undoes only their own edits.
// The host relays between guests, so everyone is connected to the host only.

const PEERJS = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
const ICE = [{urls: 'stun:stun.l.google.com:19302'}];
const COLORS = ['#3fa7ff', '#ff6fb1', '#7bd88f', '#c792ea', '#ffb454', '#5fd7d7'];
const CHUNK = 48000;  // characters per data channel message (they're capped somewhere above 64 KB)
const TICK = 120;     // ms between looks for changes
const POSE_EVERY = 66;

export function createTogether(api) {
  const {THREE, $} = api;
  const me = {id: Math.random().toString(36).slice(2, 8), name: localStorage.getItem('togetherName') || ''};
  const s = {
    role: null,       // 'host' | 'guest' | null
    peer: null,       // PeerJS
    room: null,       // the host's invite code
    links: [],        // open connections (a guest has one: the host)
    synced: false,    // the house is shared (host: from the start; guest: once the host's house is open here)
    known: new Map(), // item id -> what was last sent or received for it
    house: '',        // the house's settings, as last sent or received
    uid: new WeakMap(),  // save entry -> item id
    byUid: new Map(),    // item id -> object
    next: 0,
    queue: Promise.resolve(),  // incoming messages, one at a time (a new item's model loads before the next)
    people: new Map(),   // person id -> {name, color, avatar, box, sel}
    timer: 0, lastPose: 0, sentSel: undefined, sentPose: '',
  };

  // ---------- the panel ----------
  const panel = $('together');
  const show = open => { panel.hidden = !open; $('togBtn').classList.toggle('on', open); if (open) render(); };
  $('togBtn').onclick = e => { e.currentTarget.blur(); show(panel.hidden); };
  addEventListener('pointerdown', e => { if (!panel.hidden && !panel.contains(e.target) && !$('togBtn').contains(e.target)) show(false); }, true);
  addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) { show(false); e.stopImmediatePropagation(); } }, true);
  $('togName').value = me.name;
  $('togName').oninput = e => { me.name = e.target.value.trim().slice(0, 24); localStorage.setItem('togetherName', me.name); };
  $('togName').onchange = () => broadcast({t: 'hello', ...hello()});
  const status = (msg, bad = false) => { $('togStat').textContent = msg; $('togStat').classList.toggle('text-danger', bad); };

  function render() {
    const on = !!s.role;
    $('togIdle').hidden = on; $('togOn').hidden = !on;
    if (!on) { $('togManualBox').hidden = true; return; }
    $('togInviteRow').hidden = s.role !== 'host' || !s.room;
    $('togLink').value = s.room ? inviteLink(s.room) : '';
    $('togManualBtn').hidden = s.role !== 'host';
    const list = $('togPeople'); list.textContent = '';
    const row = (name, color, note) => {
      const d = document.createElement('div'); d.className = 'tog-person';
      d.innerHTML = `<span class="dot" style="background:${color}"></span><span class="nm"></span><span class="note"></span>`;
      d.querySelector('.nm').textContent = name; d.querySelector('.note').textContent = note || ''; list.append(d);
    };
    row(displayName(me.name) + ' (you)', 'var(--accent)', s.role === 'host' ? 'host' : '');
    for (const p of s.people.values()) row(displayName(p.name), p.color, p.host ? 'host' : '');
  }
  const displayName = n => n || 'Friend';
  const inviteLink = room => location.origin + location.pathname + '#join=' + room;

  $('togHost').onclick = () => host();
  $('togCopy').onclick = async () => { try { await navigator.clipboard.writeText($('togLink').value); status('Invite link copied. Send it to your friend.'); } catch { $('togLink').select(); } };
  $('togLeave').onclick = () => leave('You left.');
  $('togJoinBtn').onclick = () => { const v = $('togJoinCode').value.trim(); return v.startsWith('PP1') ? manualGuest() : join(v); };
  $('togManualBtn').onclick = () => manualHost();

  // ---------- connections: PeerJS, or codes pasted by hand ----------
  let peerLib = null;
  function loadPeer() {
    return peerLib ??= new Promise((res, rej) => {
      if (window.Peer) return res(window.Peer);
      const el = document.createElement('script'); el.src = PEERJS;
      el.onload = () => res(window.Peer);
      el.onerror = () => { peerLib = null; rej(new Error("couldn't load the connection library (offline?)")); };
      document.head.append(el);
    });
  }
  /** A connection both kinds share: send(object), and onMessage / onClose. Long messages are cut into pieces. */
  function wrap(sendRaw, close) {
    const L = {id: null, name: '', sendRaw, close, onMessage: null, onClose: null, parts: new Map(), closed: false};
    L.send = obj => {
      const text = JSON.stringify(obj);
      if (text.length <= CHUNK) return sendRaw(text);
      const id = Math.random().toString(36).slice(2), n = Math.ceil(text.length / CHUNK);
      for (let i = 0; i < n; i++) sendRaw(JSON.stringify({t: 'part', id, i, n, d: text.slice(i * CHUNK, (i + 1) * CHUNK)}));
    };
    L.receive = text => {
      let m; try { m = JSON.parse(text); } catch { return; }
      if (m.t === 'part') {
        const got = L.parts.get(m.id) || []; got[m.i] = m.d; L.parts.set(m.id, got);
        if (got.filter(x => x !== undefined).length < m.n) return;
        L.parts.delete(m.id); try { m = JSON.parse(got.join('')); } catch { return; }
      }
      L.onMessage?.(m);
    };
    L.ended = () => { if (L.closed) return; L.closed = true; L.onClose?.(); };
    return L;
  }
  const fromPeerConn = c => { const L = wrap(t => c.send(t), () => c.close()); c.on('data', d => L.receive(d)); c.on('close', L.ended); c.on('error', L.ended); return L; };
  const fromChannel = (ch, pc) => {
    const L = wrap(t => ch.send(t), () => pc.close());
    ch.onmessage = e => L.receive(e.data); ch.onclose = L.ended;
    pc.onconnectionstatechange = () => { if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) L.ended(); };
    return L;
  };

  async function host() {
    if (!api.cur.save) return status('Open or start a house first: that is the one you share.', true);
    if (!api.game) return status('Choose your game folder first.', true);
    s.role = 'host'; s.synced = true; startSharing(true); render();
    status('Connecting…');
    try {
      const Peer = await loadPeer();
      s.room = Math.random().toString(36).slice(2, 10);
      const peer = s.peer = new Peer('plotplanner-' + s.room);
      peer.on('open', () => { render(); status('Ready. Copy the invite link and send it to your friend.'); });
      peer.on('connection', c => c.on('open', () => addLink(fromPeerConn(c))));
      peer.on('error', e => status(`The connection server: ${e.type || e.message}. You can still connect with codes instead.`, true));
      peer.on('disconnected', () => { if (s.role === 'host') peer.reconnect(); });
    } catch (e) { s.room = null; render(); status(`Couldn't reach the connection server (${e.message}). Connect with codes instead.`, true); }
  }
  async function join(code) {
    const room = String(code || '').replace(/^.*#join=/, '').trim();
    if (!/^[a-z0-9]{4,}$/.test(room)) return status('That invite link or code looks wrong.', true);
    if (!api.game) return status('Choose your game folder first, then open the invite again.', true);
    if (s.role === 'guest' && s.joined === room) return;  // already in (or on the way): pressing Join again changes nothing
    if (s.role) leave();
    s.role = 'guest'; s.joined = room; render(); status('Connecting to your friend…'); joinTimeout();
    api.charaChanged();  // unless you picked one, you look different from your host
    try {
      const Peer = await loadPeer();
      const peer = s.peer = new Peer();
      peer.on('open', () => {
        const c = peer.connect('plotplanner-' + room, {reliable: true, serialization: 'raw'});
        c.on('open', () => addLink(fromPeerConn(c)));
        if (c.peerConnection) watch(c.peerConnection);
      });
      peer.on('error', e => status(e.type === 'peer-unavailable' ? "That invite isn't open any more: the host may have left. Ask for a new one."
        : `The connection server: ${e.type || e.message}. Ask your friend to connect with codes instead.`, true));
    } catch (e) { status(`Couldn't reach the connection server (${e.message}). Ask your friend to connect with codes instead.`, true); }
  }

  // Codes by hand: the host makes one, the friend pastes it and gets one back, the host pastes that.
  const packCode = async desc => {
    const bytes = new TextEncoder().encode(JSON.stringify(desc));
    const z = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    return 'PP1' + btoa(String.fromCharCode(...z));
  };
  const unpackCode = async code => {
    const b = atob(code.trim().replace(/^PP1/, '').replace(/\s+/g, '')), z = Uint8Array.from(b, c => c.charCodeAt(0));
    return JSON.parse(await new Response(new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
  };
  const gathered = pc => new Promise(res => {
    if (pc.iceGatheringState === 'complete') return res();
    const t = setTimeout(res, 4000);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
  let manualPc = null;
  /** Says so when the two browsers can't reach each other. */
  function watch(pc) {
    pc.addEventListener('iceconnectionstatechange', () => {
      console.info('Together: connection', pc.iceConnectionState);
      if (pc.iceConnectionState === 'failed')
        status("Couldn't connect: your two browsers can't reach each other directly (a firewall, VPN or strict network in between). Try another network, or turn off the VPN.", true);
    });
  }
  /** Joining that hasn't got anywhere after a while: say so. */
  function joinTimeout() {
    clearTimeout(s.joinTimer);
    s.joinTimer = setTimeout(() => { if (s.role === 'guest' && !s.synced) status("Still not connected. If it stays like this, your friend's invite may be old, or a firewall or VPN is in the way: try the codes instead.", true); }, 20000);
  }
  async function manualHost() {
    const box = $('togManualBox'); box.hidden = false;
    $('togManualText').textContent = 'Making your code…'; $('togCode').value = ''; $('togAnswer').value = '';
    const pc = manualPc = new RTCPeerConnection({iceServers: ICE});
    const ch = pc.createDataChannel('plotplanner', {ordered: true});
    ch.onopen = () => { pc.opened = true; box.hidden = true; addLink(fromChannel(ch, pc)); };
    watch(pc);
    await pc.setLocalDescription(await pc.createOffer()); await gathered(pc);
    $('togCode').value = await packCode(pc.localDescription);
    $('togManualText').textContent = 'Send this code to your friend. They paste it under "Join with a code" and send you one back: paste that below.';
    $('togAnswerRow').hidden = false;
  }
  $('togAnswerBtn').onclick = async () => {
    try {
      const pc = manualPc; await pc.setRemoteDescription(await unpackCode($('togAnswer').value));
      if (!pc.opened) status('Connecting…');  // may be in already: "joined" stays
    }
    catch (e) { status(`That code didn't work: ${e.message}`, true); }
  };
  async function manualGuest() {
    if (!api.game) return status('Choose your game folder first.', true);
    let offer; try { offer = await unpackCode($('togJoinCode').value); } catch { return status("That doesn't look like a code from PlotPlanner.", true); }
    if (s.role) leave();
    s.role = 'guest'; render(); joinTimeout();
    api.charaChanged();  // unless you picked one, you look different from your host
    const pc = new RTCPeerConnection({iceServers: ICE});
    pc.ondatachannel = e => {  // it may be open already when it's announced: then onopen never comes
      const ch = e.channel, go = () => { if (!ch.linked) { ch.linked = true; addLink(fromChannel(ch, pc)); } };
      if (ch.readyState === 'open') go(); else ch.onopen = go;
    };
    watch(pc);
    await pc.setRemoteDescription(offer);
    await pc.setLocalDescription(await pc.createAnswer()); await gathered(pc);
    const box = $('togManualBox'); box.hidden = false; $('togAnswerRow').hidden = true;
    $('togCode').value = await packCode(pc.localDescription);
    $('togManualText').textContent = 'Send this code back to your friend. You join as soon as they paste it.';
  }

  // ---------- people ----------
  const hello = () => ({id: me.id, name: me.name, spec: api.charaSpec(), ver: api.gameVersion});
  function addLink(L) {
    s.links.push(L);
    L.onMessage = m => { s.queue = s.queue.then(() => receive(L, m)).catch(e => console.error('Together:', e)); };
    L.onClose = () => {
      s.links = s.links.filter(x => x !== L);
      const gone = [...s.people.values()].filter(p => p.link === L);
      for (const p of gone) { dropPerson(p.id); if (s.role === 'host') broadcast({t: 'bye', from: p.id}); }
      if (s.role === 'guest') leave('The host left. You keep the house as it is now, unsaved: save it to keep it.');
      else { status(gone.length ? `${displayName(gone[0].name)} left.` : 'A connection closed.'); render(); }
    };
    L.send({t: 'hello', ...hello(), host: s.role === 'host'});
    if (s.role === 'host') {
      api.flushTransforms();
      L.send({t: 'open', save: api.cur.save, name: api.cur.name, uids: listUids()});
      for (const p of s.people.values()) if (p.link !== L) L.send({t: 'hello', ...p.hello, host: false});  // everyone already here
    }
  }
  function person(id, link) {
    let p = s.people.get(id);
    if (!p) { p = {id, link, name: '', color: COLORS[s.people.size % COLORS.length], avatar: null, box: null, hello: null}; s.people.set(id, p); }
    return p;
  }
  function dropPerson(id) {
    const p = s.people.get(id); if (!p) return;
    if (p.avatar) { api.scene.remove(p.avatar.root); p.avatar.label?.material.map.dispose(); }
    if (p.box) api.scene.remove(p.box);
    s.people.delete(id); render(); api.wake();
  }
  function broadcast(m, except = null) { for (const L of s.links) if (L !== except) L.send(m); }

  function leave(why) {
    clearInterval(s.timer); s.timer = 0;
    for (const L of s.links) { L.onClose = null; try { L.close(); } catch {} }
    s.links = []; s.peer?.destroy(); s.peer = null; s.room = null; s.joined = null; s.role = null; s.synced = false;
    api.charaChanged();
    for (const id of [...s.people.keys()]) dropPerson(id);
    s.known.clear(); s.byUid.clear();
    manualPc = null; clearTimeout(s.joinTimer); render(); status(why || '');
    if (location.hash.startsWith('#join=')) history.replaceState(null, '', location.pathname + location.search);  // a reload doesn't join again
  }

  // ---------- the house's items, by id ----------
  function walkSave(fn) {
    const go = list => { for (const e of list || []) { fn(e); go(e.attachments); } };
    go(api.cur.save?.interiorFurniture);
  }
  function listUids() { const out = []; walkSave(e => out.push(uidOf(e))); return out; }
  function uidOf(entry) {
    let u = s.uid.get(entry);
    if (!u) { u = me.id + '-' + (s.next++); s.uid.set(entry, u); }
    return u;
  }
  const parentUid = o => { const p = api.meta.get(o)?.parent; return p ? uidOf(api.meta.get(p).entry) : null; };
  function itemState(o) {
    const e = api.meta.get(o).entry, t = api.transformOf(o);
    const {attachments, ...rest} = e;
    return {...rest, transform: {...e.transform, location: t.location, rotation: t.rotation}};
  }
  const sig = (o, st = itemState(o)) => JSON.stringify([st, parentUid(o)]);

  /** Start comparing: what's there now counts as sent (for the host, before the first guest; for a guest, once the
   *  host's house is open). */
  function startSharing() {
    s.known.clear(); s.byUid.clear();
    for (const o of api.objs) { const u = uidOf(api.meta.get(o).entry); s.byUid.set(u, o); s.known.set(u, sig(o)); }
    s.house = JSON.stringify(api.houseSnap());
    clearInterval(s.timer); s.timer = setInterval(tick, TICK);
  }
  function tick() {
    if (!s.synced || !api.cur.save) return;
    if (s.links.length) sendChanges();
    sendSelection(); sendPose();
  }
  function sendChanges() {
    const seen = new Set();
    for (const o of api.objs) {
      const m = api.meta.get(o); if (!m) continue;
      const u = uidOf(m.entry); seen.add(u); s.byUid.set(u, o);
      const st = itemState(o), g = sig(o, st);
      if (s.known.get(u) === g) continue;
      s.known.set(u, g);
      broadcast({t: 'item', from: me.id, u, p: parentUid(o), e: st, i: m.list.indexOf(m.entry)});
    }
    for (const u of [...s.known.keys()]) if (!seen.has(u)) { s.known.delete(u); s.byUid.delete(u); broadcast({t: 'del', from: me.id, u}); }
    const h = JSON.stringify(api.houseSnap());
    if (h !== s.house) { s.house = h; broadcast({t: 'house', from: me.id, s: JSON.parse(h)}); }
  }
  function sendSelection() {
    const o = api.sel, u = o && api.meta.get(o) ? uidOf(api.meta.get(o).entry) : null;
    if (u === s.sentSel) return;
    s.sentSel = u; broadcast({t: 'sel', from: me.id, u});
  }
  function sendPose() {
    const now = performance.now();
    if (now - s.lastPose < POSE_EVERY) return;
    s.lastPose = now;
    const pl = api.player, ch = api.chara;
    const pose = api.walking ? {f: [pl.feet.x, pl.feet.y, pl.feet.z].map(v => Math.round(v * 1000) / 1000), y: Math.round((ch.yaw ?? 0) * 1000) / 1000, a: ch.cur || 'idle'} : null;
    const key = JSON.stringify(pose);
    if (key === s.sentPose && now - (s.poseAt || 0) < 2000) return;  // unchanged: now and then anyway, for anyone new
    s.sentPose = key; s.poseAt = now;
    broadcast({t: 'pose', from: me.id, p: pose});
  }

  // ---------- receiving ----------
  async function receive(L, m) {
    if (s.role === 'host' && ['item', 'del', 'house', 'sel', 'pose', 'hello'].includes(m.t)) broadcast(m, L);  // relay
    switch (m.t) {
      case 'hello': {
        if (m.id === me.id) return;
        const p = person(m.id, L); p.name = m.name; p.host = !!m.host; p.hello = {id: m.id, name: m.name, spec: m.spec, ver: m.ver};
        if (m.ver && api.gameVersion && m.ver !== api.gameVersion)
          status(`${displayName(m.name)} has game version ${m.ver}, you have ${api.gameVersion}: items new in one of them may not show for the other.`, true);
        else status(s.role === 'host' ? `${displayName(m.name)} joined.` : `Connected to ${displayName(m.name)}.`);
        if (p.avatar) { api.scene.remove(p.avatar.root); p.avatar = null; }  // name or look changed: built again
        render(); return;
      }
      case 'open': {
        if (s.role !== 'guest') return;
        status('Opening the shared house…');
        const ok = await api.joinSave(m.save, m.name);
        if (ok === false) { leave('You stayed in your own house.'); return; }
        let i = 0; walkSave(e => s.uid.set(e, m.uids[i++]));
        s.synced = true; startSharing();
        status(`You're in ${displayName([...s.people.values()].find(p => p.host)?.name)}'s house. Changes show for both of you.`);
        return;
      }
      case 'bye': dropPerson(m.from); return;
      case 'sel': { const p = person(m.from, L); p.sel = m.u; showSel(p); api.wake(); return; }
      case 'pose': { const p = person(m.from, L); p.pose = m.p; if (m.p) await ensureAvatar(p); if (p.avatar) p.avatar.root.visible = !!m.p; api.wake(); return; }
    }
    if (!s.synced) return;
    if (m.t === 'item') {
      let o = s.byUid.get(m.u);
      if (o && !api.objs.includes(o)) { s.byUid.delete(m.u); o = null; }
      if (o) {
        if (api.isDragging(o)) return;  // ours while we drag it; ours goes out when we let go
        await api.updateItem(o, m.e);
      } else {
        const parent = m.p ? s.byUid.get(m.p) : null;
        o = await api.addItem({...m.e, attachments: []}, parent, m.i);
        if (!o) return;  // no model for it here
        s.uid.set(api.meta.get(o).entry, m.u); s.byUid.set(m.u, o);
      }
      s.known.set(m.u, sig(o));
      for (const p of s.people.values()) if (p.sel === m.u) showSel(p);
      api.wake();
    } else if (m.t === 'del') {
      const o = s.byUid.get(m.u);
      s.known.delete(m.u); s.byUid.delete(m.u);
      if (o && api.objs.includes(o)) {
        for (const x of api.family(o)) { const u = uidOf(api.meta.get(x).entry); s.known.delete(u); s.byUid.delete(u); }
        api.removeItem(o);
      }
      api.wake();
    } else if (m.t === 'house') {
      s.house = JSON.stringify(m.s); api.setHouse(m.s); api.wake();
    }
  }

  // ---------- what the others have selected: a box in their colour ----------
  function showSel(p) {
    const o = p.sel ? s.byUid.get(p.sel) : null;
    if (!o || !api.objs.includes(o)) { if (p.box) p.box.visible = false; return; }
    if (!p.box) { p.box = new THREE.BoxHelper(o, new THREE.Color(p.color)); p.box.material.depthTest = false; p.box.renderOrder = 10; api.scene.add(p.box); }
    p.box.setFromObject(o); p.box.visible = true; p.box.userData.of = o;
  }

  // ---------- their characters ----------
  async function ensureAvatar(p) {
    if (p.avatar || p.building) return p.building;
    p.building = (async () => {
      const a = await api.buildCharacter(p.hello?.spec);
      if (!a || !s.people.has(p.id)) return;
      a.label = nameLabel(displayName(p.name), p.color); a.label.position.y = 1.85; a.root.add(a.label);
      a.target = new THREE.Vector3(); a.yaw = 0; a.placed = false;
      api.scene.add(a.root); p.avatar = a;
    })().finally(() => { p.building = null; });
    return p.building;
  }
  /** A nameplate as the game draws them: pale blue letters with a dark blue edge and a soft glow, no box, the same
   *  size on screen however far. */
  function nameLabel(text, color) {
    const c = document.createElement('canvas'), g = c.getContext('2d'), px = 44, font = `600 ${px}px "Trebuchet MS", "Segoe UI", system-ui, sans-serif`;
    g.font = font; const tw = Math.ceil(g.measureText(text).width), w = tw + 28, h = 72; c.width = w; c.height = h;
    const y = h / 2 + 2;
    g.font = font; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.shadowColor = '#3f8fe8'; g.shadowBlur = 10; g.strokeStyle = '#0e2c55'; g.lineWidth = 7; g.strokeText(text, 14, y);
    g.shadowBlur = 0; g.fillStyle = '#e8f6ff'; g.fillText(text, 14, y);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({map: tex, depthTest: false, transparent: true, sizeAttenuation: false, toneMapped: false}));
    const H = 0.036; sp.scale.set(H * w / h, H, 1); sp.renderOrder = 11;
    return sp;
  }
  /** Every frame: the others' characters glide to where they were last told, and play what they play. */
  function step(dt) {
    for (const p of s.people.values()) {
      if (p.box?.visible && p.box.userData.of) p.box.setFromObject(p.box.userData.of);
      const a = p.avatar; if (!a || !p.pose) continue;
      a.target.fromArray(p.pose.f);
      if (!a.placed || a.root.position.distanceTo(a.target) > 4) { a.root.position.copy(a.target); a.yaw = p.pose.y; a.placed = true; }
      else a.root.position.lerp(a.target, 1 - Math.exp(-dt * 14));
      let d = p.pose.y - a.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); a.yaw += d * Math.min(1, dt * 14);
      a.root.rotation.y = a.yaw;
      a.play(p.pose.a); a.mixer.update(dt);
    }
  }
  const busy = () => [...s.people.values()].some(p => p.avatar?.root.visible);

  // An invite link opened (the page loaded with it, or it was pasted into the address bar): join.
  function checkInvite() {
    const room = /#join=([a-z0-9]+)/.exec(location.hash)?.[1];
    if (!room || s.role) return;
    $('togJoinCode').value = room; show(true);
    join(room);
  }
  addEventListener('hashchange', () => { if (!api.starting?.()) checkInvite(); });  // (the page's start checks when it is done)

  return {step, busy, checkInvite, get active() { return !!s.role; }, get role() { return s.role; },
    /** Your character changed: the others build it again. */
    charaChanged: () => { if (s.role) broadcast({t: 'hello', ...hello()}); },
    /** For tests: who's here and what we see of them. */
    debug: () => ({role: s.role, synced: s.synced, links: s.links.length, items: s.known.size, people: [...s.people.values()].map(p => ({name: p.name,
      avatar: !!p.avatar, shown: !!p.avatar?.root.visible, at: p.avatar?.root.position.toArray().map(v => +v.toFixed(2)), anim: p.pose?.a, sel: p.sel, box: !!p.box?.visible}))})};
}
