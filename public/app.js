const state = {
  me: null,
  token: localStorage.getItem('dimbim-token') || null,
  contacts: [],
  currentCallTarget: null,
  localStream: null,
  peer: null,
  events: null
};

const els = {
  displayName: document.querySelector('#displayName'),
  email: document.querySelector('#email'),
  phone: document.querySelector('#phone'),
  password: document.querySelector('#password'),
  connectBtn: document.querySelector('#connectBtn'),
  disconnectBtn: document.querySelector('#disconnectBtn'),
  status: document.querySelector('#status'),
  presence: document.querySelector('#presence'),
  contactName: document.querySelector('#contactName'),
  contactTarget: document.querySelector('#contactTarget'),
  addContactBtn: document.querySelector('#addContactBtn'),
  contactsList: document.querySelector('#contactsList'),
  messageTarget: document.querySelector('#messageTarget'),
  messageText: document.querySelector('#messageText'),
  sendMessageBtn: document.querySelector('#sendMessageBtn'),
  loadHistoryBtn: document.querySelector('#loadHistoryBtn'),
  messageLogs: document.querySelector('#messageLogs'),
  callTarget: document.querySelector('#callTarget'),
  startCallBtn: document.querySelector('#startCallBtn'),
  endCallBtn: document.querySelector('#endCallBtn'),
  callStatus: document.querySelector('#callStatus'),
  localVideo: document.querySelector('#localVideo'),
  remoteVideo: document.querySelector('#remoteVideo')
};

const appendLog = (text) => {
  const p = document.createElement('p');
  p.className = 'small';
  p.textContent = text;
  els.messageLogs.prepend(p);
};

const authHeaders = () => (state.token ? { Authorization: `Bearer ${state.token}` } : {});

const api = async (path, { method = 'POST', payload, withAuth = false } = {}) => {
  const response = await fetch(path, {
    method,
    headers: {
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
      ...(withAuth ? authHeaders() : {})
    },
    body: payload ? JSON.stringify(payload) : undefined
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Erreur API');
  return data;
};

const renderContacts = () => {
  els.contactsList.innerHTML = '';
  state.contacts.forEach((contact) => {
    const li = document.createElement('li');
    li.innerHTML = `<strong>${contact.name}</strong><br><span class="small">${contact.target}</span>`;
    li.addEventListener('click', () => {
      els.messageTarget.value = contact.target;
      els.callTarget.value = contact.target;
    });

    const removeBtn = document.createElement('button');
    removeBtn.textContent = 'Supprimer';
    removeBtn.className = 'secondary';
    removeBtn.onclick = async (event) => {
      event.stopPropagation();
      try {
        const out = await api(`/api/contacts/${contact.id}`, { method: 'DELETE', withAuth: true });
        state.contacts = out.contacts;
        renderContacts();
      } catch (error) {
        appendLog(`❌ ${error.message}`);
      }
    };

    li.appendChild(removeBtn);
    els.contactsList.appendChild(li);
  });
};

const syncContacts = async () => {
  if (!state.token) return;
  const out = await api('/api/contacts', { method: 'GET', withAuth: true });
  state.contacts = out.contacts;
  renderContacts();
};

const connectEvents = () => {
  if (!state.token) return;
  if (state.events) state.events.close();

  const events = new EventSource(`/api/events?token=${encodeURIComponent(state.token)}`);
  state.events = events;

  events.addEventListener('register-success', (event) => {
    const data = JSON.parse(event.data);
    state.me = data.me;
    els.status.textContent = `Connecté: ${data.me.displayName} (${data.me.email || data.me.phone})`;
    els.presence.textContent = `Utilisateurs connectés: ${data.connectedUsers}`;
    appendLog('Connexion sécurisée ✅');
    syncContacts().catch(() => {});
  });

  events.addEventListener('presence-update', (event) => {
    const data = JSON.parse(event.data);
    els.presence.textContent = `Utilisateurs connectés: ${data.connectedUsers}`;
  });

  events.addEventListener('new-message', (event) => {
    const data = JSON.parse(event.data);
    appendLog(`[${new Date(data.createdAt).toLocaleTimeString()}] ${data.fromDisplayName}: ${data.text}`);
  });

  events.addEventListener('incoming-call', async (event) => {
    const data = JSON.parse(event.data);
    const accept = window.confirm(`Appel entrant de ${data.from.displayName}. Accepter ?`);
    if (!accept) return;
    await ensureMedia();
    createPeerConnection(data.from.email || data.from.phone);
    await state.peer.setRemoteDescription(new RTCSessionDescription(data.offer));
    const answer = await state.peer.createAnswer();
    await state.peer.setLocalDescription(answer);
    await api('/api/call/answer', {
      payload: { target: data.from.email || data.from.phone, answer },
      withAuth: true
    });
    els.callStatus.textContent = `En appel avec ${data.from.displayName}`;
  });

  events.addEventListener('call-answered', async (event) => {
    const data = JSON.parse(event.data);
    if (!state.peer) return;
    await state.peer.setRemoteDescription(new RTCSessionDescription(data.answer));
    els.callStatus.textContent = `En appel avec ${data.from.displayName}`;
  });

  events.addEventListener('ice-candidate', async (event) => {
    const data = JSON.parse(event.data);
    if (!state.peer) return;
    try {
      await state.peer.addIceCandidate(new RTCIceCandidate(data.candidate));
    } catch {
      // ignore invalid candidates
    }
  });

  events.addEventListener('call-ended', () => closeCall());
};

const ensureMedia = async () => {
  if (state.localStream) return;
  state.localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  els.localVideo.srcObject = state.localStream;
};

const createPeerConnection = (target) => {
  state.currentCallTarget = target;
  state.peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });

  state.peer.ontrack = (event) => {
    els.remoteVideo.srcObject = event.streams[0];
  };

  state.peer.onicecandidate = async (event) => {
    if (!event.candidate || !state.currentCallTarget) return;
    await api('/api/call/ice', {
      payload: { target: state.currentCallTarget, candidate: event.candidate },
      withAuth: true
    });
  };

  state.localStream.getTracks().forEach((track) => state.peer.addTrack(track, state.localStream));
};

const closeCall = () => {
  if (state.peer) state.peer.close();
  state.peer = null;
  state.currentCallTarget = null;
  els.remoteVideo.srcObject = null;
  els.callStatus.textContent = 'Aucun appel en cours';
};

els.connectBtn.onclick = async () => {
  try {
    const data = await api('/api/auth', {
      payload: {
        displayName: els.displayName.value,
        email: els.email.value,
        phone: els.phone.value,
        password: els.password.value
      }
    });
    state.token = data.token;
    localStorage.setItem('dimbim-token', state.token);
    connectEvents();
  } catch (error) {
    appendLog(`❌ ${error.message}`);
  }
};

els.disconnectBtn.onclick = async () => {
  if (!state.token) return;
  try {
    await api('/api/logout', { payload: {}, withAuth: true });
  } catch {
    // ignore
  }
  if (state.events) state.events.close();
  state.events = null;
  state.me = null;
  state.token = null;
  state.contacts = [];
  renderContacts();
  localStorage.removeItem('dimbim-token');
  els.status.textContent = 'Non connecté';
};

els.addContactBtn.onclick = async () => {
  if (!state.token) return appendLog('❌ Connecte-toi d’abord');
  const name = els.contactName.value.trim();
  const target = els.contactTarget.value.trim();
  if (!name || !target) return;

  try {
    const out = await api('/api/contacts', { payload: { name, target }, withAuth: true });
    state.contacts = out.contacts;
    renderContacts();
    els.contactName.value = '';
    els.contactTarget.value = '';
  } catch (error) {
    appendLog(`❌ ${error.message}`);
  }
};

els.sendMessageBtn.onclick = async () => {
  if (!state.token) return appendLog('❌ Connecte-toi d’abord');
  const target = els.messageTarget.value.trim();
  const text = els.messageText.value.trim();
  if (!target || !text) return;

  try {
    const out = await api('/api/message', { payload: { target, text }, withAuth: true });
    appendLog(`➡️ To ${out.message.to}: ${out.message.text}`);
    els.messageText.value = '';
  } catch (error) {
    appendLog(`❌ ${error.message}`);
  }
};

els.loadHistoryBtn.onclick = async () => {
  if (!state.token) return appendLog('❌ Connecte-toi d’abord');
  const target = els.messageTarget.value.trim();
  if (!target) return appendLog('❌ Cible manquante');

  try {
    const out = await api(`/api/messages?target=${encodeURIComponent(target)}`, {
      method: 'GET',
      withAuth: true
    });
    out.messages.forEach((msg) => {
      appendLog(`[${new Date(msg.createdAt).toLocaleTimeString()}] ${msg.fromDisplayName}: ${msg.text}`);
    });
  } catch (error) {
    appendLog(`❌ ${error.message}`);
  }
};

els.startCallBtn.onclick = async () => {
  try {
    if (!state.token) throw new Error('Connecte-toi d’abord');
    const target = els.callTarget.value.trim();
    if (!target) throw new Error('Cible manquante');

    await ensureMedia();
    createPeerConnection(target);
    const offer = await state.peer.createOffer();
    await state.peer.setLocalDescription(offer);

    await api('/api/call/start', {
      payload: { target, offer },
      withAuth: true
    });

    els.callStatus.textContent = `Appel en cours vers ${target}...`;
  } catch (error) {
    els.callStatus.textContent = `Erreur appel: ${error.message}`;
  }
};

els.endCallBtn.onclick = async () => {
  try {
    if (state.token && state.currentCallTarget) {
      await api('/api/call/end', {
        payload: { target: state.currentCallTarget },
        withAuth: true
      });
    }
  } catch {
    // ignore
  }
  closeCall();
};

if (state.token) connectEvents();
